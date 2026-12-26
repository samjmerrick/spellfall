import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  accountsServer,
  back,
  beginRun,
  changeSetting,
  closeDevices,
  CLOUD,
  comeBack,
  decks,
  device,
  kept,
  local,
  makeDeck,
  openScreen,
  person,
  played,
  saysCloud,
  signedIn,
  signIn,
  signOut,
  site,
  slotOf,
  stored,
  type Accounts,
  type Site,
} from './site';

// The cloud-saves build. SESSION_DIR=<folder of the sign-in hooks> runs these against a real PocketBase.
let accounts: Accounts;
let web: Site;
let n = 0;
test.beforeAll(async () => {
  accounts = await accountsServer();
  web = await site(CLOUD, '/spellfall/', accounts);
});
test.afterAll(async () => {
  web.close();
  await accounts.close();
});
// They wait for real pushes and retries, which are seconds apart.
test.describe.configure({ timeout: 90_000 });
test.afterEach(closeDevices);
test.beforeEach(() => void Object.assign(web, { down: false, delay: 0 }));

const someone = () => person(accounts, web, `player${++n}@example.com`);
const MIN = 60_000;
const HOUR = 60 * MIN;
/** A push follows a change by a few seconds. */
const soon = { timeout: 15_000 };

test('the sign-in helper is the one the accounts server comes with', () => {
  test.skip(!process.env.SESSION_DIR);
  const read = (...path: string[]) => readFileSync(join(...path), 'utf8');
  expect(read(import.meta.dirname, '../../src/vendor/session/browser.js')).toBe(
    read(process.env.SESSION_DIR!, 'browser.js'),
  );
});

test('signing in goes to /auth/sign-in and back, and takes the progress and the run along', async ({
  browser,
}) => {
  const me = await someone();
  const { open, errors } = await device(browser, web, { save: slotOf(played('Mine', 3), Date.now() - HOUR) });
  const page = await open();
  await beginRun(page);
  await page.goto(web.url);
  await openScreen(page, 'Settings');
  await expect(page.getByTestId('cloud-hint')).toContainText('works the same without it');
  await signIn(page, web, me);
  await expect.poll(me.decks, soon).toBe('Mine');
  const [row] = await me.rows();
  expect(row).toMatchObject({ slot: 1, user: me.id, schemaVersion: 9 });
  expect(row!.data.activeRun).not.toBeNull();
  // No token anywhere the page could read, and none sent.
  expect(await page.evaluate(() => JSON.stringify(localStorage) + document.cookie)).not.toMatch(
    /eyJ|games_session/,
  );
  expect(web.seen.filter((r) => r.headers.authorization)).toEqual([]);
  expect(errors).toEqual([]);
});

test('a save from the version with Google sign-in is still its owner’s, and its old token is not used', async ({
  browser,
}) => {
  const [me, other] = [await someone(), await someone()];
  const claims = Buffer.from(JSON.stringify({ exp: 4e9, id: me.id, type: 'auth' })).toString('base64url');
  const storage = {
    pocketbase_auth: JSON.stringify({ token: `e30.${claims}.x`, record: { id: me.id, email: me.email } }),
  };
  await me.put(played('In the account', 2), HOUR);
  const save = slotOf(played('Newer here', 1), Date.now() - MIN);
  const mine = await device(browser, web, { who: me, storage, save });
  const page = await mine.open();
  await expect.poll(me.decks, soon).toBe('Newer here');
  expect(await kept(page)).toEqual(['In the account']);
  // Signed in as someone else, it isn't theirs.
  const theirs = await device(browser, web, { who: other, storage, save });
  const second = await theirs.open();
  await expect.poll(() => decks(second)).toBe('');
  expect(await stored(second)).toHaveProperty(`save-of-${me.id}`);
  expect((await other.newest())?.decks ?? []).toEqual([]);
  expect(web.seen.filter((r) => r.headers.authorization)).toEqual([]);
});

test.describe('on load', () => {
  test('the account’s copy wins when it is newer, however late, even if someone starts playing', async ({
    browser,
  }) => {
    const me = await someone();
    await me.put(played('Account', 5), MIN);
    const save = slotOf(played('Browser', 9), Date.now() - HOUR, me);
    const { open, errors } = await device(browser, web, { who: me, save });
    web.delay = 1500;
    const page = await open();
    await beginRun(page);
    await expect(page.getByTestId('save-notice')).toContainText('Loaded a newer save', soon);
    expect(await decks(page)).toBe('Account');
    web.delay = 0;
    // Nothing is thrown away: the run just begun carries on, and the older copy is kept.
    await expect(page.getByRole('button', { name: /Continue run · Pyra/ })).toBeVisible();
    expect(await kept(page)).toEqual(['Browser']);
    await expect.poll(async () => !!(await me.newest())?.activeRun, soon).toBe(true);
    expect(await me.decks()).toBe('Account');
    expect(errors).toEqual([]);
  });

  test('a setting changed meanwhile doesn’t make an old save the newer one', async ({ browser }) => {
    const me = await someone();
    await me.put(played('Account', 5), MIN);
    const { open } = await device(browser, web, { who: me }); // a browser with no save at all
    web.delay = 1000;
    const page = await open();
    await changeSetting(page);
    await expect.poll(() => decks(page), soon).toBe('Account');
    web.delay = 0;
    await page.waitForTimeout(5000);
    expect((await me.rows()).map((r) => r.data.decks[0]?.name)).toEqual(['Account']);
  });

  test('the browser’s copy wins when it is newer, and the other is kept', async ({ browser }) => {
    const me = await someone();
    await me.put(played('Account', 9), HOUR);
    const save = slotOf(played('Browser', 5), Date.now() - MIN, me);
    const { open } = await device(browser, web, { who: me, save });
    const page = await open();
    await expect.poll(me.decks, soon).toBe('Browser');
    expect(await decks(page)).toBe('Browser');
    expect(await kept(page)).toEqual(['Account']);
  });
});

test('signing in with progress in both: the one further along wins, the other is kept, and its run goes on', async ({
  browser,
}) => {
  const me = await someone();
  await me.put(played('Account', 50), HOUR);
  const less = await device(browser, web, { save: slotOf(played('Browser', 1), Date.now() - HOUR) });
  let page = await less.open();
  await beginRun(page);
  await page.goto(web.url);
  await signIn(page, web, me);
  await expect.poll(() => decks(page)).toBe('Account');
  expect(await kept(page)).toEqual(['Browser']);
  await openScreen(page, 'Decks');
  await back(page);
  await expect(page.getByRole('button', { name: /Continue run · Pyra/ })).toBeVisible();
  await expect.poll(async () => !!(await me.newest())?.activeRun, soon).toBe(true);

  const more = await device(browser, web, { save: slotOf(played('Further', 90), Date.now() - 2 * HOUR) });
  page = await more.open();
  await signIn(page, web, me);
  await expect.poll(me.decks, soon).toBe('Further');
  expect(await kept(page)).toEqual(['Account']);
  await expect.poll(async () => !!(await local(page)).activeRun).toBe(true);
});

test('the sign-in ends while playing: it says so, keeps saving here, and catches up later', async ({
  browser,
}) => {
  const me = await someone();
  const { open, errors } = await device(browser, web, {
    who: me,
    save: slotOf(played('Mine', 3), Date.now() - HOUR, me),
  });
  const page = await open();
  await expect.poll(me.decks, soon).toBe('Mine');
  accounts.endSignIns(me.email);
  await beginRun(page);
  await page.waitForTimeout(5000); // past the next push
  await expect(page.getByRole('main', { name: 'Run' })).toBeVisible(); // not interrupted
  await back(page);
  await expect(page.getByTestId('save-notice')).toContainText('Your sign-in has ended');
  await saysCloud(page, 'saved on this device only');
  await expect(page.getByTestId('cloud-sign-in')).toBeVisible();
  await makeDeck(page, 'After it ended');
  await expect.poll(() => decks(page)).toBe('Mine,After it ended');
  await page.goto(web.url);
  await signIn(page, web, me);
  // Read it as another device would: the test's own sign-in has ended too.
  const elsewhere = await (await device(browser, web)).open();
  await signIn(elsewhere, web, me);
  await expect.poll(() => decks(elsewhere), soon).toBe('Mine,After it ended');
  expect((await local(elsewhere)).activeRun).not.toBeNull();
  expect(errors).toEqual([]);
});

test('offline at the start and later: plays on, says so, and catches up by itself', async ({ browser }) => {
  const me = await someone();
  const { open, errors } = await device(browser, web, {
    who: me,
    save: slotOf(played('Mine', 3), Date.now() - HOUR, me),
  });
  let page = await open();
  await expect.poll(me.decks, soon).toBe('Mine');
  web.down = true;
  await makeDeck(page, 'Offline one');
  await saysCloud(page, 'Offline: your save is safe');
  await page.close();

  page = await open();
  await saysCloud(page, 'Offline: your save is safe');
  await signedIn(page, me);
  await back(page);
  await beginRun(page);
  await expect.poll(async () => !!(await local(page)).activeRun).toBe(true);
  web.down = false;
  // Nothing is done here to wake it: it tries again every half minute.
  await expect.poll(me.decks, { timeout: 45_000 }).toBe('Mine,Offline one');
  expect((await me.newest())?.activeRun).not.toBeNull();
  await expect(page.getByRole('main', { name: 'Run' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('an old save opened without a connection doesn’t replace a newer account save', async ({ browser }) => {
  const me = await someone();
  await me.put(played('Account', 5), MIN);
  const save = slotOf(played('Browser', 2), Date.now() - HOUR, me);
  const { open } = await device(browser, web, { who: me, save });
  const first = await open();
  await expect.poll(() => decks(first), soon).toBe('Account'); // so that it knows who is signed in
  await me.put(played('Account later', 6));
  await first.close();
  web.down = true;
  const page = await open();
  await makeDeck(page, 'A few taps');
  web.down = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect.poll(() => decks(page), soon).toBe('Account later');
  expect(await kept(page)).toContain('Account');
  expect(await me.decks()).toBe('Account later');
});

test('two tabs, one account: both tabs’ play reaches it', async ({ browser }) => {
  const me = await someone();
  const save = slotOf(played('Mine', 3), Date.now() - HOUR, me);
  const { open, errors } = await device(browser, web, { who: me, save });
  const [a, b] = [await open(), await open()];
  await expect.poll(me.decks, soon).toBe('Mine');
  await makeDeck(b, 'Second tab');
  await comeBack(a);
  await expect.poll(() => a.evaluate(() => document.readyState)).toBe('complete');
  await makeDeck(a, 'First tab');
  await expect.poll(me.decks, soon).toBe('Mine,Second tab,First tab');
  await comeBack(b);
  await expect(b.getByRole('main', { name: 'Decks' })).toContainText('First tab');
  expect(await kept(b)).toEqual([]);
  expect(errors).toEqual([]);
});

test('two devices: one left open picks up what was played on the other, run included', async ({
  browser,
}) => {
  const me = await someone();
  const save = slotOf(played('Mine', 3), Date.now() - HOUR, me);
  const one = await (await device(browser, web, { who: me, save })).open();
  await expect.poll(me.decks, soon).toBe('Mine');
  const two = await (await device(browser, web, { who: me })).open();
  await expect.poll(() => decks(two), soon).toBe('Mine');
  await beginRun(two);
  await expect.poll(async () => !!(await me.newest())?.activeRun, soon).toBe(true);
  await comeBack(one);
  await expect(one.getByRole('button', { name: /Continue run · Pyra/ })).toBeVisible(soon);

  // Both now play without seeing each other: the last to play wins, and the other's is kept.
  await back(two);
  await makeDeck(two, 'On two');
  await expect.poll(me.decks, soon).toBe('Mine,On two');
  await makeDeck(one, 'On one');
  await expect.poll(me.decks, soon).toBe('Mine,On one');
  const copies = (await stored(one))['save-kept-by-sync'] as { profile: { decks: { name: string }[] } }[];
  expect(copies[0]!.profile.decks.map((d) => d.name)).toEqual(['Mine', 'On two']);
  await comeBack(two);
  await expect(two.getByRole('main', { name: 'Decks' })).toContainText('On one', soon);
  expect((await me.newest())?.activeRun).not.toBeNull();
});

test('a different person on the same browser neither gets nor replaces the first one’s save', async ({
  browser,
}) => {
  const [first, second] = [await someone(), await someone()];
  await second.put(played('Second', 1), 48 * HOUR);
  const { open, errors } = await device(browser, web, {
    save: slotOf(played('First', 9), Date.now() - HOUR),
  });
  const page = await open();
  await signIn(page, web, first);
  await expect.poll(first.decks, soon).toBe('First');
  await signOut(page);
  // Still the first person's, and not in the account.
  await back(page);
  await beginRun(page);
  await page.goto(web.url);

  await signIn(page, web, second);
  await expect.poll(() => decks(page)).toBe('Second');
  expect((await local(page)).activeRun).toBeNull();
  await makeDeck(page, 'Theirs');
  await expect.poll(second.decks, soon).toBe('Second,Theirs');
  await signOut(page);

  await signIn(page, web, first);
  await expect.poll(() => decks(page)).toBe('First');
  await expect.poll(async () => !!(await first.newest())?.activeRun, soon).toBe(true);
  expect((await local(page)).activeRun).not.toBeNull();
  expect(await first.decks()).toBe('First');
  expect(await second.decks()).toBe('Second,Theirs');
  expect((await second.rows()).every((r) => r.data.activeRun === null)).toBe(true);
  expect(errors).toEqual([]);
});

test('someone else signing in from another page of the site can’t mix up two accounts', async ({
  browser,
}) => {
  const [first, second] = [await someone(), await someone()];
  const save = slotOf(played('First', 9), Date.now() - HOUR, first);
  const { context, open } = await device(browser, web, { who: first, save });
  const page = await open();
  await expect.poll(first.decks, soon).toBe('First');
  await beginRun(page);
  await context.addCookies(second.cookies);
  await expect(page.getByTestId('save-notice')).toContainText('another player’s', soon);
  expect(await decks(page)).toBe('');
  await makeDeck(page, 'New start');
  await expect.poll(second.decks, soon).toBe('New start');
  expect(await first.decks()).toBe('First');
  await context.addCookies(first.cookies);
  await comeBack(page);
  await expect.poll(async () => !!(await first.newest())?.activeRun, soon).toBe(true);
  expect(await decks(page)).toBe('First');
});

test('a save code loaded while signed out can’t replace an account’s progress', async ({ browser }) => {
  const me = await someone();
  const save = slotOf(played('Mine', 30), Date.now() - HOUR, me);
  const { open } = await device(browser, web, { who: me, save });
  const page = await open();
  await expect.poll(me.decks, soon).toBe('Mine');
  await signOut(page);
  const { saveCode } = await import('./helpers');
  await page.getByRole('textbox', { name: 'Paste save code' }).fill(saveCode(played('From a code', 1)));
  await page.getByRole('button', { name: 'Paste save code' }).click();
  await page.getByRole('button', { name: 'Replace my save with this code' }).click();
  await expect.poll(() => decks(page)).toBe('From a code');
  await signIn(page, web, me);
  await expect.poll(() => decks(page)).toBe('Mine');
  expect(await me.decks()).toBe('Mine');
  expect(await kept(page)).toEqual(['From a code']);
});

test('a damaged save is replaced by the account’s', async ({ browser }) => {
  const me = await someone();
  await me.put(played('Account', 5), HOUR);
  const save = { 'save-slot-a': { seq: 1, json: '{', checksum: 'x' } };
  const { context } = await device(browser, web, { who: me, save });
  const page = await context.newPage();
  await page.goto(web.url);
  await expect(page.getByRole('main', { name: 'Main menu' })).toBeVisible();
  await expect.poll(() => decks(page)).toBe('Account');
  expect(Object.keys(await stored(page)).some((k) => k.startsWith('save-broken-'))).toBe(true);
});

test('finds the accounts server by itself when it comes back', async ({ browser }) => {
  const me = await someone();
  const { open } = await device(browser, web, { save: slotOf(played('Mine', 3), Date.now() - HOUR) });
  web.down = true;
  const page = await open();
  await openScreen(page, 'Settings');
  await expect(page.getByRole('heading', { name: 'Cloud save' })).toHaveCount(0);
  web.down = false;
  await expect(page.getByTestId('cloud-sign-in')).toBeVisible({ timeout: 40_000 });
  await signIn(page, web, me);
  await expect.poll(me.decks, soon).toBe('Mine');
});

test('without an accounts server the game still plays and saves', async ({ browser }) => {
  const alone = await site(CLOUD, '/spellfall/');
  try {
    const { open } = await device(browser, alone);
    const page = await open();
    await makeDeck(page, 'Alone');
    await openScreen(page, 'Settings');
    await expect(page.getByRole('heading', { name: 'Cloud save' })).toHaveCount(0);
    expect(await decks(page)).toBe('Alone');
  } finally {
    alone.close();
  }
});
