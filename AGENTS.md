# Spellfall

Single-player card battler (PWA) for phones (portrait) and desktop: open board with chosen targets, spell speeds, priority and a stack. Forked from Lanefall (3-lane game; old spec `docs/v1/spec.md`). **The spec is `docs/spec.md` — it is the source of truth.**

## Commands

- `pnpm dev` — dev server
- `pnpm lint` — ESLint + Prettier check (`pnpm format` to fix)
- `pnpm typecheck` — `tsc -b`
- `pnpm test` — Vitest unit and simulation tests (includes a light bot smoke test, about a minute; `SIM_SCALE=10 pnpm test:sim` for the full soak)
- `pnpm test:sim` — only the simulation tests (CI runs `coverage` + `test:sim` instead of `test`)
- `pnpm coverage` — unit tests with the coverage gate (≥90%) on `src/rules`, `src/run` and `src/save`
- `pnpm e2e` — Playwright (builds both versions, serves on :4173, tests at 360×740, 390×844, 430×932, plus desktop at 1440×900 and 1024×640). `SESSION_DIR=<folder of the session hooks>` runs `cloud.spec.ts` against a real PocketBase
- `pnpm screens` — regenerate the committed screenshots in `docs/screens/` (every screen at the 3 phone viewports and 1440×900; also checks overflow)
- `pnpm sim [n] [easy|normal|hard] [easy|normal|hard] [factionA] [factionB]` — bot-vs-bot matches (win rate, first-player win rate, turns)
- `pnpm sim:run [n] [easy|normal|hard] [ascension]` — bot roguelike runs per hero, all cards, heroes and relics (win rate, nodes cleared)
- `pnpm content:text` — rewrite every card's `text` in `cards.json` from its data (`src/rules/text.ts`)
- `pnpm content:paths` — regenerate `tests/fixtures/run-paths.json` (e2e run paths) after run or content changes
- `pnpm build` — production build in `dist/`, without cloud saves. `CLOUD_SAVES=1 pnpm build` includes them (see Hosting)

## Folder rules

- `src/rules/` — pure rules. No React, no DOM, no `src/ui` imports. Lint bans `Math.random` and `Date` here, in `src/run/`
  and `src/ai/`: all randomness comes from the seeded RNG in game state.
- `src/content/` — JSON content, validated by Zod schemas.
- `src/run/`, `src/ai/` — roguelike run and meta progression (Ascension, stats); opponent planners.
- `src/save/` — profile schema (Zod), two-slot saves over IndexedDB, migrations (`tests/fixtures/save-v*.json`), save codes,
  and cloud sync (`cloud.ts`, `pocketbase.ts`; see Hosting).
- `src/ui/` — React screens. Only sends actions to the rules and animates returned events; never computes results.
- `tools/sim/` — CLI simulators. `tests/unit`, `tests/sim`, `tests/e2e` — tests.

## Rules notes

- Public API is `src/rules/index.ts`: `initMatch`, `legalActions(state)` (for the player with priority, or both during the
  mulligan), `applyAction(state, action) → { state, events }`, `viewFor(state, player, { seeHand? })`, `eventsFor`.
- Actions: `mulligan`, `choose` (a Discover pick, see spec), `playUnit` (with a board position; On Play targets are optional, otherwise the ability waits on the stack for a `target` action, see `awaitingAbility`), `castSpell`, `attack`, `pass` (empty stack: end
  turn; otherwise resolve the whole stack). Burst resolves at once; Fast/Slow spells and attacks go on `state.stack`.
- Card behaviour is data (`src/content/cards.json`, schema `src/rules/schema.ts`: `speed`, `targets[]`, `target`/`target2`
  selectors). Add a primitive in `src/rules/effects.ts` only when no combination of existing ones can express a card.
- Card text is generated from data and must match `cards.json` (run `pnpm content:text` after editing a card). Upgraded cards are
  `<id>+` (`upgradeCard` in `src/rules/content.ts`). `tests/unit/rules/content.test.ts` plays every card and its upgrade.
- Append new cards to the end of `cards.json`: deck share codes index the collectible list by position.
- AI: `src/ai` (`act(difficulty, view, rng, clock?)`, one action per call, from `viewFor`); Easy, Normal, Hard (`hard.ts`,
  deterministic unless given a clock; the UI passes one). Weights in `src/content/ai-weights.json`.
- The match UI is `src/ui/duel/` (store, screen, AI worker). It plays Quick Play, run matches (`startRun`, autosaved whenever
  the player gets priority). It shows the state before an action while that action's events play, then snaps to the result. URL params
  `?seed=N&speed=0.05` make matches deterministic and fast for Playwright.
- Desktop layouts are `src/ui/styles/desktop.css`; its media query matches `DESKTOP_QUERY` in `src/ui/useDesktop.ts`. The match
  log's wording is `src/ui/duel/log.ts`.
- UI screens: `src/ui/app.ts` (navigation + profile + autosave). Bump `CURRENT_SCHEMA` and add a migration + fixture whenever
  the profile shape changes.
- Runs (`src/run/`) are config (seed, hero, card pool) + a list of choices; `replayRun` rebuilds the state, and `applyChoice` is
  the only way to change it. Hero passives, relics and boss rules become `MatchConfig.modifiers` (`turnStart`, `startHand`,
  `heroHp`); a boss's `ai.seesHand` reveals your hand to its planner. Run content is `heroes.json`, `relics.json`,
  `enemies.json`, `events.json` (schemas in `src/run/content.ts`); run phases are map, match, reward, shop, rest, treasure,
  event, actCleared, over.
- Meta progression is `src/run/meta.ts` (`ascension.json`, `recordRunResult`, `statsSummary`). There are no levels, XP, unlocks or tutorial: all cards, heroes and relics are available from the start. The `unlock` field left in `cards.json` and `heroes.json` is unused..
- Tests: `tests/unit/rules/` (helpers `setup`, `place`, `give`, `cast`, `play`, `attack`, `pass`); bulk and determinism in
  `tests/sim/rules-bulk.test.ts` with the bots in `tools/sim/rules-bot.ts`. e2e: `tests/e2e/duel.ts` (`playCard`, `attackOnce`,
  `playDuel`) plays matches by tapping.

## Hosting

The game is static files that anyone can host in any folder; the README says how, and has the cloud-save rules for players.

- **Any folder:** Vite's base is relative (`./`). Use `import.meta.env.BASE_URL`, never a hard-coded `/`. The only
  root-relative addresses are `/api/` and `/auth/`, and only cloud saves may use them. `vite build --base=/some/folder/` must
  keep working too: hosts build with it.
- **Service worker** (`src/sw.ts`): answers only for the files in its precache list, so it can't touch other games, `/api` or
  `/auth` on the same host. No fallback page, no runtime caching, and a redirected page is refused. It auto-updates: a new
  build installs and reloads the page.
- **Cloud saves are off by default.** `CLOUD_SAVES=1` when building sets `__CLOUD_SAVES__` (`vite.config.ts`). The default build must not show
  anything about accounts, ask for `/api` or `/auth`, or contain the PocketBase SDK.
- **The page never holds a token.** The sign-in is a cookie that `/auth/` sets. Create the PocketBase client with an empty
  `BaseAuthStore`, never the default store: that one sends tokens left in local storage by other games on the origin. The cookie can
  become someone else's at any time, so always ask for records by user id.
- `src/vendor/session/` is third-party: don't edit it, only replace it with a newer version.
- **Never lose progress.** Which copy wins is decided in `src/save/cloud.ts` (pure, unit-tested); `src/ui/cloud.ts` asks the
  server and shows the result; `src/ui/app.ts` writes the save and notices other tabs. `tests/e2e/cloud.spec.ts` and
  `hosting.spec.ts` test it. Traps: a new or merely opened save looks newer than the account's, so compare progress
  (`progressOf`) and the save as it was before asking (`Mark`), not only times; put a copy somewhere safe before
  replacing it; and go through `showProfile` to replace the profile, because the run and match stores hold parts of the old one.
- The change time and owner live beside the save in the slot record (`savedAt`, `owner`), not in the profile, so they need no
  schema bump. The collection name, fields and slots are a contract with `pocketbase/migrations/`: change both together, with a
  new migration file, never by editing the old one.

## Working rules

- One milestone (V0–V8, see spec) per branch and PR; don't start the next until CI is green. CI runs on PRs and `main`
  (jobs `check` and `e2e` in parallel). Merging to `main` can deploy: check with the owner first. Pushing a `v*` tag makes a
  GitHub release with both builds.
- The repository is public: no real hostnames, addresses or names in code, tests, docs or commits.
- Spec silent on something? Pick the simplest option and log it in `docs/decisions.md` (date, question, decision).
- Any game-rule change updates `docs/spec.md` in the same PR.
- After UI changes, run `pnpm e2e` and look at `test-results/screens/*.png` before committing.
- New dependency → one-line reason in the PR description.
- **Show changes every time.** After every batch of changes, show the owner screenshots (`pnpm screens`, or
  `test-results/screens/*.png` from `pnpm e2e`) of what changed, with a short list of what to look at; UI changes are shown
  before their PR.
