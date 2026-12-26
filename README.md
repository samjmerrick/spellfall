# Spellfall

A single-player card battler for phones and desktop browsers: an open board where you choose every attack's target, spell
speeds, priority and a stack that lets the opponent answer on either turn, and five colour factions. Quick Play,
roguelike runs, meta progression and deck building. Installable, offline-capable web app.

It is a folder of static files. Your progress stays in your browser, and there is nothing to sign in to unless you add
[cloud saves](#cloud-saves).

## Host it

```bash
pnpm install
pnpm build
```

Put what is in `dist/` in any folder on any web host. It needs Node 22 and pnpm to build, and no server of its own. All its
addresses are relative, so the folder can have any name; its address must end in a slash, which web servers see to. Each
[release](../../releases) also has the built files as a zip.

- **HTTPS** is needed for installing it and for playing offline (`localhost` also works). Without it the game plays online.
- **Updates:** let browsers check `index.html` and `sw.js` for changes (`Cache-Control: no-cache`). Everything in
  `assets/` can be cached for good.
- **Next to other games or apps on one host:** its service worker keeps and answers for the game's own files only, and never
  keeps a page that was redirected.
- **Moving:** progress belongs to the address it was made at, and browser-only progress does not follow to another one. Take
  it along with a save code (Settings, Backup).

## Cloud saves

Off by default. With them on, people can sign in and carry on from another device. Build with:

```bash
CLOUD_SAVES=1 pnpm build
```

The game then expects these at the root of the same origin (`https://games.example.com/api/…` for a game at
`https://games.example.com/spellfall/`):

- **`/api/`**: a [PocketBase](https://pocketbase.io) with the `spellfall_saves` collection, which
  `pocketbase/migrations/1_spellfall_saves.js` makes: put that file in PocketBase's migrations folder. It holds two records
  per person, for their eyes only, linked to PocketBase's own `users`.
- **`/auth/`**: a sign-in that keeps PocketBase's sign-in in an HttpOnly cookie, so the page never holds a token. Tested with
  PocketBase 0.40.6 and the `session` hooks, whose browser helper is in `src/vendor/session/`. The game uses:

| Address                         |                                                        |
| ------------------------------- | ------------------------------------------------------ |
| `GET /auth/me`                  | `{ id, email, … }` of the person signed in, or 401     |
| `GET /auth/sign-in?next=<path>` | A page that signs someone in and goes back to `<path>` |
| `POST /auth/sign-out`           | Ends the sign-in in this browser                       |

`/api/` must take that cookie as the person's sign-in, and answer 401, not an empty list, when it has ended.

Without that server the game still plays and saves in the browser, and tries again every half minute.

### Which save wins

The game always saves in the browser first, and copies that to the account a few seconds after each change.

- **Opening the game, or coming back to it:** the newer copy. What you play while waiting for the account's answer doesn't make
  an old save the newer one, unless you play for over a minute: then the copy that is further along wins.
- **Signing in with progress in a browser nobody had signed in to:** the copy that is further along (runs and matches
  played, Ascension, decks).
- **Someone else signing in:** they get their own save. The previous person's is put aside in that browser and comes back when
  they sign in there again.
- **Two tabs:** they share one save. A tab that finds a newer one loads it instead of saving over it.
- **Two devices played at the same time:** the last one played.
- **Signed out or offline:** progress stays in the browser, says so, and goes to the account later.

An unfinished run moves over to the copy that wins when that has none. A copy that loses with progress of its own is not
deleted. There is no screen for these; they are in the browser's IndexedDB, in the database `spellfall`:

| Key                 |                                             |
| ------------------- | ------------------------------------------- |
| `save-kept-by-sync` | The last ten copies that lost, newest first |
| `save-of-<user id>` | Put aside for that person                   |

## Development

```bash
pnpm install
pnpm dev
```

`pnpm e2e` tests both builds in a browser, with a small stand-in for the accounts server (`tests/e2e/stub.ts`). With
`SESSION_DIR=<folder of the session hooks>` it downloads PocketBase and uses the real thing. The other commands are in
[`AGENTS.md`](AGENTS.md), and the full design in [`docs/spec.md`](docs/spec.md).

Pushing a tag such as `v1.2.3` tests it and attaches both builds to a GitHub release. Nothing else is published.

Forked from Lanefall, a 3-lane simultaneous-reveal game (its spec is kept in `docs/v1/spec.md`). `src/vendor/session/` is the
session helper, MIT, with its licence.
