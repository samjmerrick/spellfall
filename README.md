# Spellfall

A single-player card battler for phones and desktop browsers: an open board where you choose every attack's target, spell
speeds, priority and a stack that lets the opponent answer on either turn, and five colour factions. Quick Play,
roguelike runs, meta progression and deck building. Installable, offline-capable web app.

Forked from Lanefall, a 3-lane simultaneous-reveal game (its spec is kept in `docs/v1/spec.md`).

See [`docs/spec.md`](docs/spec.md) for the full design and milestone plan, and [`AGENTS.md`](AGENTS.md) for commands.

**Play it:** https://apps.samjmerrick.com/spellfall/ (installable; deployed from `main` to Sam's home server by `~/apps/bin/deploy`).
Progress is saved on your device and works offline. Signing in with Google (Settings, Cloud save) is optional and keeps a
copy of your save in the cloud so it follows you between devices. See "Hosting" in
[`AGENTS.md`](AGENTS.md).

```bash
pnpm install
pnpm dev
```
