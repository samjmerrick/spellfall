// A web server for a build in any folder, with an accounts server behind it, and browsers with saves in them.
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, createReadStream, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Profile } from '../../src/save';
import { newProfile } from './helpers';
import { stub } from './stub';

const root = join(import.meta.dirname, '../..');
export const PLAIN = join(root, 'dist');
/** Built by playwright.config.ts, next to the default build. */
export const CLOUD = join(root, 'dist-cloud');
export const PASSWORD = 'an invented password';

export interface Accounts {
  port: number;
  /** Where the site must listen, when the accounts server has to know its address. */
  sitePort?: number;
  add(email: string): Promise<void>;
  endSignIns(email: string): void;
  close(): Promise<void>;
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
};

export type Site = Awaited<ReturnType<typeof site>>;
/** Serves `files` under `folder`, and /api and /auth from the accounts server. Everything else is "another game". */
export async function site(files: string, folder: string, accounts?: Accounts) {
  const seen: { method: string; path: string; headers: IncomingHttpHeaders }[] = [];
  const web = { seen, files, down: false, delay: 0, gate: false };
  const server = createServer((req, res) => {
    void (async () => {
      const { pathname } = new URL(req.url!, 'http://x');
      seen.push({ method: req.method!, path: pathname, headers: req.headers });
      if (/^\/(api|auth)\//.test(pathname) && accounts) {
        if (web.delay) await new Promise((r) => setTimeout(r, web.delay));
        if (web.down) return void req.socket.destroy();
        const options = { port: accounts.port, host: '127.0.0.1', path: req.url, method: req.method };
        const to = request({ ...options, headers: req.headers }, (from) => {
          res.writeHead(from.statusCode!, from.headers);
          from.pipe(res);
        });
        to.on('error', () => res.destroy());
        return void req.pipe(to);
      }
      const path = decodeURIComponent(pathname);
      if (!path.startsWith(folder) || path === '/blank') {
        const found = path === '/blank' || /^\/(api|auth|crater)\//.test(path);
        return void res
          .writeHead(found ? 200 : 404, { 'content-type': 'text/html' })
          .end(`elsewhere: ${path}`);
      }
      // The page itself still loads, so that the test has one; the service worker's own request for it is redirected.
      const page = path === folder || path === `${folder}index.html`;
      if (web.gate && page && req.headers['sec-fetch-dest'] !== 'document')
        return void res.writeHead(302, { location: '/auth/sign-in' }).end();
      const file = join(web.files, normalize(`/${path.slice(folder.length) || 'index.html'}`));
      if (!existsSync(file)) return void res.writeHead(404).end('not found');
      res.writeHead(200, {
        'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
        'cache-control': 'no-cache',
      });
      createReadStream(file).pipe(res);
    })();
  });
  await new Promise<void>((r) => server.listen(accounts?.sitePort ?? 0, '127.0.0.1', r));
  const origin = `http://localhost:${(server.address() as AddressInfo).port}`;
  return Object.assign(web, {
    origin,
    url: origin + encodeURI(folder),
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  });
}

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => resolve(port));
    });
  });

/** A real PocketBase with this repository's migration and the sign-in in SESSION_DIR. */
async function pocketbase(session: string): Promise<Accounts> {
  const { getPocketBase } = (await import(pathToFileURL(join(session, 'pocketbase.mjs')).href)) as {
    getPocketBase(folder: string): Promise<string>;
  };
  const program = process.env.PB_BIN ?? (await getPocketBase(join(tmpdir(), 'spellfall-dev-pocketbase')));
  const dir = mkdtempSync(join(tmpdir(), 'spellfall-dev-pb-'));
  cpSync(session, join(dir, 'hooks/session'), {
    recursive: true,
    filter: (f) => !f.startsWith(join(session, 'test')),
  });
  writeFileSync(join(dir, 'hooks/main.pb.js'), 'require(`${__hooks}/session/hook.js`);\n');
  // The tests sign in more often than the sign-in limits allow. PocketBase's own rate limits stay on.
  writeFileSync(
    join(dir, 'hooks/session.config.js'),
    "module.exports = { appName: 'Games', cookieName: 'games_session', limits: { perAccount: 1000, perAddress: 1000, windowSeconds: 900 } };\n",
  );
  const [port, sitePort] = [await freePort(), await freePort()];
  const flags = [
    `--dir=${dir}/data`,
    `--hooksDir=${dir}/hooks`,
    `--migrationsDir=${root}/pocketbase/migrations`,
    '--hooksWatch=false',
    '--automigrate=false',
    '--dev=false',
  ];
  const env = { ...process.env, PUBLIC_URL: `http://localhost:${sitePort}` };
  const child = spawn(program, ['serve', `--http=127.0.0.1:${port}`, ...flags], { env });
  let log = '';
  for (const out of [child.stdout, child.stderr]) out.on('data', (d) => (log += String(d)));
  const people = (...args: string[]) =>
    execFileSync(program, ['people', ...args, ...flags], { env, encoding: 'utf8' });
  await expect
    .poll(
      async () => {
        if (child.exitCode !== null) throw new Error(log);
        return (await fetch(`http://127.0.0.1:${port}/api/health`).catch(() => null))?.ok;
      },
      { timeout: 20_000 },
    )
    .toBe(true);
  return {
    port,
    sitePort,
    async add(email) {
      const token = /set-password\?token=([A-Za-z0-9]+)/.exec(people('add', email))![1]!;
      const res = await fetch(`http://127.0.0.1:${port}/auth/set-password`, {
        method: 'POST',
        redirect: 'manual',
        headers: { origin: env.PUBLIC_URL },
        body: new URLSearchParams({ token, 'new-password': PASSWORD }),
      });
      if (res.status !== 303) throw new Error(await res.text());
    },
    endSignIns: (email) => void people('sign-out', email),
    async close() {
      child.kill();
      await new Promise((r) => child.on('exit', r));
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** The real accounts server when SESSION_DIR is the sign-in's folder, or else a stand-in with the same answers. */
export const accountsServer = (): Promise<Accounts> =>
  process.env.SESSION_DIR ? pocketbase(process.env.SESSION_DIR) : stub(PASSWORD);

export interface SavedRow {
  id: string;
  user: string;
  slot: number;
  updatedAt: number;
  schemaVersion: number;
  data: Profile;
}
export type Person = Awaited<ReturnType<typeof person>>;
/** Someone's account, used directly rather than through the game. */
export async function person(accounts: Accounts, web: Site, email: string) {
  await accounts.add(email);
  const at = `http://127.0.0.1:${accounts.port}`;
  const signIn = await fetch(`${at}/auth/sign-in`, {
    method: 'POST',
    redirect: 'manual',
    headers: { origin: web.origin },
    body: new URLSearchParams({ email, password: PASSWORD, next: '/' }),
  });
  const cookie = signIn.headers.getSetCookie()[0]!.split(';')[0]!;
  const go = async (path: string, method = 'GET', json?: unknown) => {
    const res = await fetch(at + path, {
      method,
      headers: { cookie, origin: web.origin, 'content-type': 'application/json' },
      body: json ? JSON.stringify(json) : undefined,
    });
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
    return (await res.json()) as unknown;
  };
  const { id } = (await go('/auth/me')) as { id: string };
  const records = '/api/collections/spellfall_saves/records';
  const rows = async () =>
    ((await go(records)) as { items: SavedRow[] }).items.sort((a, b) => b.updatedAt - a.updatedAt);
  const [name, value] = cookie.split('=') as [string, string];
  return {
    email,
    id,
    rows,
    /** The deck names in this account's newest save, or null without one. */
    decks: async () => (await rows())[0]?.data.decks.map((d) => d.name).join() ?? null,
    newest: async () => (await rows())[0]?.data ?? null,
    cookies: [{ name, value, url: web.origin, httpOnly: true, sameSite: 'Lax' as const }],
    /** Saves a profile as another device would. */
    async put(profile: Profile, ago = 0, slot?: 1 | 2) {
      const old = await rows();
      const to = slot ?? (old.length === 0 ? 1 : old.length === 1 ? 3 - old[0]!.slot : old[1]!.slot);
      const body = { slot: to, updatedAt: Date.now() - ago, schemaVersion: 9, data: profile };
      const there = old.find((r) => r.slot === to);
      await (there
        ? go(`${records}/${there.id}`, 'PATCH', body)
        : go(records, 'POST', { user: id, ...body }));
      return body.updatedAt;
    },
  };
}

/** An invented profile: the deck's name marks whose it is, and `matches` is how far along. */
export function played(deck: string, matches = 0): Profile {
  const p = newProfile();
  p.decks.push({ id: 'd1', name: deck, cover: 'ember-spark-imp', cards: ['ember-spark-imp'] });
  p.nextDeckId = 2;
  if (matches) p.stats.quickPlay.d1 = { played: matches, won: 0 };
  return p;
}

function checksum(json: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < json.length; i++) h = Math.imul(h ^ json.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0');
}
/** What the browser holds after `profile` was saved there. Without an owner: before anyone signed in. */
export function slotOf(profile: Profile, savedAt: number, owner?: Person) {
  const json = JSON.stringify(profile);
  const slot = { seq: 3, checksum: checksum(json), json, savedAt, ...(owner && { owner: owner.id }) };
  // Whoever has an owner has synced before: the save was made from a cloud copy that has been replaced since.
  const base = { at: 1, progress: 'earlier', run: null };
  return { 'save-slot-a': slot, ...(owner && { [`cloud-base-${owner.id}`]: base }) };
}

/** Everything in the game's own store. */
export const stored = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const open = indexedDB.open('spellfall');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const store = open.result.transaction('keyval').objectStore('keyval');
          const [keys, values] = [store.getAllKeys(), store.getAll()];
          store.transaction.oncomplete = () => {
            open.result.close();
            resolve(Object.fromEntries(keys.result.map((k, i) => [k, values.result[i] as unknown])));
          };
        };
      }),
  );
/** The save the browser would load now. */
export async function local(page: Page): Promise<Profile> {
  const all = await stored(page);
  const slots = [all['save-slot-a'], all['save-slot-b']] as ({ seq: number; json: string } | undefined)[];
  const [newest] = slots.filter((s) => s !== undefined).sort((a, b) => b.seq - a.seq);
  return JSON.parse(newest!.json) as Profile;
}
export const decks = async (page: Page) => (await local(page)).decks.map((d) => d.name).join();
/** The decks in the copies that lost, newest first. */
export const kept = async (page: Page) =>
  (((await stored(page))['save-kept-by-sync'] ?? []) as { profile: Profile }[]).map(
    (k) => k.profile.decks[0]?.name,
  );

const contexts: BrowserContext[] = [];
/** After every test: an open page keeps drawing the game, and slows down all that follow. */
export async function closeDevices() {
  for (const context of contexts.splice(0)) await context.close();
}
/** A browser of its own, perhaps with a save in it and someone signed in. */
export async function device(
  browser: Browser,
  web: Site,
  { save, who, storage = {} }: { save?: object; who?: Person; storage?: Record<string, string> } = {},
) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    reducedMotion: 'reduce',
    storageState: {
      cookies: [],
      origins: [
        {
          origin: web.origin,
          localStorage: Object.entries(storage).map(([name, value]) => ({ name, value })),
        },
      ],
    },
  });
  contexts.push(context);
  if (who) await context.addCookies(who.cookies);
  if (save) {
    const page = await context.newPage();
    await page.goto(`${web.origin}/blank`);
    await page.evaluate(
      (entries) =>
        new Promise<void>((resolve) => {
          const open = indexedDB.open('spellfall');
          open.onupgradeneeded = () => open.result.createObjectStore('keyval');
          open.onsuccess = () => {
            const store = open.result.transaction('keyval', 'readwrite').objectStore('keyval');
            for (const [key, value] of entries) store.put(value, key);
            store.transaction.oncomplete = () => {
              open.result.close();
              resolve();
            };
          };
        }),
      Object.entries(save),
    );
    await page.close();
  }
  const asked: string[] = [];
  const errors: string[] = [];
  context.on('request', (r) => asked.push(r.url()));
  async function open(query = '?seed=7&speed=0.05') {
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(web.url + query);
    await expect(page.getByRole('main', { name: 'Main menu' })).toBeVisible();
    return page;
  }
  return { context, asked, errors, open };
}

/** What the browser does when someone comes back to a tab. Headless pages always count as visible, so it is imitated. */
export const comeBack = (page: Page) =>
  page.evaluate(() => {
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
  });
export const back = (page: Page) => page.getByRole('button', { name: /^Back/ }).click();
/** Goes to a screen from wherever the page is. */
export async function openScreen(page: Page, name: string) {
  const main = page.getByRole('main', { name, exact: true });
  if (await main.isVisible()) return;
  if (!(await page.getByRole('main', { name: 'Main menu' }).isVisible())) await back(page);
  await page.getByRole('button', { name, exact: true }).click();
  await expect(main).toBeVisible();
}
export async function changeSetting(page: Page) {
  await openScreen(page, 'Settings');
  await page.getByTestId('setting-sound').click();
}
/** Makes progress that takes no match: copies a deck. */
export async function makeDeck(page: Page, name: string) {
  await openScreen(page, 'Decks');
  await page
    .getByRole('button', { name: /^Copy / })
    .first()
    .click();
  await page.getByRole('textbox', { name: 'Deck name' }).fill(name);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('main', { name: 'Decks' })).toContainText(name);
}
export async function beginRun(page: Page) {
  await page.getByRole('button', { name: 'New run' }).click();
  await page.getByRole('radio', { name: /Pyra/ }).click();
  await page.getByRole('button', { name: 'Begin run' }).click();
  await expect(page.getByRole('main', { name: 'Run' })).toBeVisible();
}
export async function saysCloud(page: Page, text: string | RegExp) {
  await openScreen(page, 'Settings');
  await expect(page.getByTestId('cloud-status')).toContainText(text, { timeout: 15_000 });
}
export async function signedIn(page: Page, who: Person) {
  // Loading someone's save can lead back to the menu, so look again.
  await expect(async () => {
    await openScreen(page, 'Settings');
    await expect(page.getByTestId('cloud-hint')).toContainText(`Signed in as ${who.email}`, {
      timeout: 2000,
    });
  }).toPass({ timeout: 15_000 });
}
export async function signIn(page: Page, web: Site, who: Person) {
  await openScreen(page, 'Settings');
  await page.getByTestId('cloud-sign-in').click();
  await page.waitForURL((u) => u.pathname === '/auth/sign-in');
  await page.getByLabel('Email').fill(who.email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForURL((u) => u.href.startsWith(web.url));
  await signedIn(page, who);
}
export async function signOut(page: Page) {
  await openScreen(page, 'Settings');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await saysCloud(page, 'Signed out');
}
