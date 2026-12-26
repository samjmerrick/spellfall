// Cloud sync: local-first. The device's save is always the one the game reads and writes; the cloud is an optional
// copy behind a signed-in account. Nothing here talks to PocketBase directly (see pocketbase.ts), so it can be
// tested with an in-memory CloudStore. The rules are written out for players in the README ("Which save wins").
//
// Each account has a "base" on this device: the cloud copy that both sides last agreed on. With it a sync can tell
// which side has changed since. Only one: that side wins. Both: the newest change time wins, as a whole, and the other
// copy is kept on this device (KEPT_KEY). There is no merging, except that an unfinished run moves over to the winner
// when that has none (carriedRun). Change times are `savedAt` locally and `updatedAt` in the cloud, copied from it.
//
// Anything pulled down goes through `migrate`, so the Zod schema and the migrations validate it exactly like a save
// code; a record that fails validation is ignored, never loaded. The cloud keeps two slots per user, like the local
// store, and a push always overwrites the older one.
import { checksum } from './checksum';
import { loadProfile, type KeyValueStore } from './slots';
import { CURRENT_SCHEMA, newProfile, type ActiveRun, type Profile } from './profile';
import { migrate } from './migrations';

export type CloudSlot = 1 | 2;
export const CLOUD_SLOTS: readonly CloudSlot[] = [1, 2];

/** One stored cloud copy. `data` is untrusted until `migrate` accepts it. */
export interface CloudRecord {
  slot: CloudSlot;
  /** Change time of the profile in `data`, in ms since the epoch. */
  updatedAt: number;
  data: unknown;
}

export interface CloudStore {
  list(): Promise<CloudRecord[]>;
  write(slot: CloudSlot, updatedAt: number, profile: Profile): Promise<void>;
}

/** The records changed between listing and writing them (another device). Sync again. */
export class CloudChangedError extends Error {}

/** A profile and when it was last changed. */
export interface Copy {
  profile: Profile;
  savedAt: number;
}

// ---- What else is kept on this device ----

/** Copies that lost to another one, newest first: `{ user, savedAt, profile }[]`. */
export const KEPT_KEY = 'save-kept-by-sync';
const KEPT_MAX = 10;
/** The save of someone who was signed in here before, put aside while another person uses this browser. */
export const asideKey = (user: string) => `save-of-${user}`;
export const baseKey = (user: string) => `cloud-base-${user}`;

export interface Base {
  /** Change time of the cloud copy that this device last pushed or pulled. */
  at: number;
  progress: string;
  run: string | null;
}

/** What a player would miss, as a fingerprint. Settings and tips don't count: changing one is not playing. */
export const progressOf = (p: Profile) =>
  checksum(JSON.stringify([p.decks, p.stats, p.ascension, p.activeRun]));
const NO_PROGRESS = progressOf(newProfile());
const runId = (run: ActiveRun | null) => run && `${run.config.heroId}:${run.config.seed}`;

export const baseOf = (copy: Copy): Base => ({
  at: copy.savedAt,
  progress: progressOf(copy.profile),
  run: runId(copy.profile.activeRun),
});
export const loadBase = async (store: KeyValueStore, user: string) =>
  ((await store.get(baseKey(user))) as Base | undefined) ?? null;
export const saveBase = (store: KeyValueStore, user: string, base: Base) => store.set(baseKey(user), base);

/** Whether `loser` has something that would be lost if only `winner` were left. */
export function worthKeeping(loser: Profile, winner: Profile, base: Base | null): boolean {
  return ![NO_PROGRESS, base?.progress, progressOf(winner)].includes(progressOf(loser));
}

export async function keepCopy(store: KeyValueStore, user: string, copy: Copy) {
  const old = ((await store.get(KEPT_KEY)) as (Copy & { user: string })[] | undefined) ?? [];
  const progress = progressOf(copy.profile);
  const others = old.filter((k) => k.user !== user || progressOf(k.profile) !== progress);
  await store.set(
    KEPT_KEY,
    [{ user, savedAt: copy.savedAt, profile: copy.profile }, ...others].slice(0, KEPT_MAX),
  );
}

export const putAside = (store: KeyValueStore, user: string, copy: Copy) =>
  store.set(asideKey(user), { savedAt: copy.savedAt, profile: copy.profile });

async function loadAside(store: KeyValueStore, user: string): Promise<Copy | null> {
  const aside = (await store.get(asideKey(user))) as { savedAt: number; profile: unknown } | undefined;
  return aside ? { savedAt: aside.savedAt, profile: migrate(aside.profile) } : null;
}

/**
 * The unfinished run to move from the copy that lost to the one that won. Not one that both sides had: then the
 * winner has finished it. `known` is false when that can't be told.
 */
export function carriedRun(
  winner: Profile,
  loser: Profile,
  base: Base | null,
  known: boolean,
): ActiveRun | null {
  const run = loser.activeRun;
  if (!run || winner.activeRun || !known || runId(run) === base?.run) return null;
  return run;
}

/** How far along a profile is. A finished run counts for more than any unfinished one. */
export function score(p: Profile): number {
  const played = (records: Record<string, { played: number }>) =>
    Object.values(records).reduce((n, r) => n + r.played, 0);
  return (
    100 * (played(p.stats.runs) + p.ascension.unlocked) +
    played(p.stats.quickPlay) +
    p.decks.length +
    (p.activeRun ? 1 + p.activeRun.choices.length : 0)
  );
}

// ---- Syncing ----

export type SyncResult =
  /** The cloud has this device's save. `savedAt` is its change time there. `run`: add it to the profile in play. */
  | { action: 'pushed' | 'same'; savedAt: number; run: ActiveRun | null; kept: boolean }
  /**
   * Show and store this profile instead. `base` goes with it. `known`: see carriedRun. `switched`: the save in this
   * browser is someone else's, so put that aside for them first.
   */
  | { action: 'pulled'; copy: Copy; base: Base | null; switched: boolean; known: boolean }
  | { action: 'none'; reason: 'nothing-to-sync' | 'app-outdated' };

/** The state of the local save at the moment the question was asked. */
export interface Mark {
  savedAt: number;
  progress: string;
}

export interface SyncOptions {
  /** The signed-in person's id. */
  user: string;
  /** Whose save this browser holds, or null when nobody has signed in with it yet. */
  owner: string | null;
  /**
   * The local save before the server was first asked: an answer that comes late, or after a failed try, is compared
   * with that, so a few taps on an old save don't make it the newer one. Default: the save as it is.
   */
  mark?: Mark;
  /** The mark is so old that what has been played since counts: then the copy that is further along wins. */
  late?: boolean;
  /** Someone is playing here right now, so this copy wins from one that another device has changed. */
  playing?: boolean;
}

interface Candidate {
  record: CloudRecord;
  /** Null when the record is unreadable. */
  profile: Profile | null;
  tooNew: boolean;
}

function inspect(record: CloudRecord): Candidate {
  const version = (record.data as { schemaVersion?: unknown } | null)?.schemaVersion;
  const tooNew = typeof version === 'number' && version > CURRENT_SCHEMA;
  if (tooNew || typeof record.updatedAt !== 'number') return { record, profile: null, tooNew };
  try {
    return { record, profile: migrate(record.data), tooNew: false };
  } catch {
    return { record, profile: null, tooNew: false };
  }
}

/** The slot a push should overwrite: an empty one, else an unreadable one, else the one with the older copy. */
function pushTarget(candidates: Candidate[]): CloudSlot {
  const bySlot = new Map(candidates.map((c) => [c.record.slot, c]));
  const empty = CLOUD_SLOTS.find((s) => !bySlot.has(s));
  if (empty) return empty;
  const unreadable = CLOUD_SLOTS.find((s) => bySlot.get(s)!.profile === null);
  if (unreadable) return unreadable;
  const [a, b] = CLOUD_SLOTS.map((s) => bySlot.get(s)!);
  return a!.record.updatedAt <= b!.record.updatedAt ? a!.record.slot : b!.record.slot;
}

function localWins(mine: Copy, remote: Copy, base: Base | null, options: SyncOptions): boolean {
  const mark = options.mark ?? { savedAt: mine.savedAt, progress: progressOf(mine.profile) };
  // The cloud copy is still the one this device's save was made from.
  if (base && remote.savedAt <= base.at && mark.savedAt >= base.at) return true;
  const start = base?.progress ?? NO_PROGRESS;
  if (mark.progress === start) {
    // Nothing played here since: the cloud copy, unless this is a late answer (below).
    if (!options.late || progressOf(mine.profile) === start) return false;
  } else if (progressOf(remote.profile) === start && remote.savedAt !== base?.at) return true; // only a setting changed there
  const furthest = () => {
    const ahead = score(mine.profile) - score(remote.profile);
    return ahead > 0 || (ahead === 0 && mine.savedAt > remote.savedAt);
  };
  // Progress made before anyone signed in always looks newer, even one match against years of play.
  if (!options.owner) return furthest();
  if (options.playing || mark.savedAt > remote.savedAt) return true;
  return !!options.late && progressOf(mine.profile) !== mark.progress && furthest();
}

/**
 * Brings the local save and the cloud copy in line. Reads the local save from the store, and writes to the cloud and
 * to the other keys above, never to the save itself: a pulled profile is returned for the caller to store and show.
 */
export async function syncProfile(
  store: KeyValueStore,
  cloud: CloudStore,
  options: SyncOptions,
): Promise<SyncResult> {
  const { user, owner } = options;
  const local = await loadProfile(store);
  // An unowned save was not made from any cloud copy, even if this person has synced here before.
  const base = owner === null ? null : await loadBase(store, user);
  const switched = owner !== null && owner !== user;
  const mine: Copy | null = switched ? await loadAside(store, user) : local.status === 'ok' ? local : null;

  const candidates = (await cloud.list()).map(inspect);
  const [newest] = [...candidates].sort((a, b) => b.record.updatedAt - a.record.updatedAt);
  // A newer version of the game wrote the newest copy: leave it alone rather than overwrite what we can't read.
  if (newest?.tooNew) return { action: 'none', reason: 'app-outdated' };
  const [remote] = candidates
    .flatMap((c) => (c.profile ? [{ profile: c.profile, savedAt: c.record.updatedAt }] : []))
    .sort((a, b) => b.savedAt - a.savedAt);

  if (switched) {
    // What is on screen isn't theirs, so it doesn't matter when it was changed or that it is being played.
    const wins = !remote || (mine !== null && localWins(mine, remote, base, { user, owner: user }));
    if (!wins) return { action: 'pulled', copy: remote, base: baseOf(remote), switched, known: false };
    // The next sync brings their own save in line with the cloud, like any other.
    const copy = mine ?? { profile: newProfile(), savedAt: Date.now() };
    return { action: 'pulled', copy, base: null, switched, known: false };
  }

  if (!mine && !remote) return { action: 'none', reason: 'nothing-to-sync' };
  const known = owner === null || base !== null;
  if (!mine) return { action: 'pulled', copy: remote!, base: baseOf(remote!), switched, known };
  if (remote && mine.savedAt === remote.savedAt) {
    await saveBase(store, user, baseOf(remote));
    return { action: 'same', savedAt: mine.savedAt, run: null, kept: false };
  }
  if (remote && !localWins(mine, remote, base, options))
    return { action: 'pulled', copy: remote, base: baseOf(remote), switched, known };

  const conflict = !!remote && remote.savedAt !== base?.at;
  const kept = conflict && worthKeeping(remote.profile, mine.profile, base);
  if (kept) await keepCopy(store, user, remote);
  // The newest time is what makes it the copy that others load, so it must be later than the one it replaces.
  const savedAt = remote ? Math.max(mine.savedAt, remote.savedAt + 1) : mine.savedAt;
  await cloud.write(pushTarget(candidates), savedAt, mine.profile);
  await saveBase(store, user, baseOf({ profile: mine.profile, savedAt }));
  const run = conflict ? carriedRun(mine.profile, remote.profile, base, known) : null;
  return { action: 'pushed', savedAt, run, kept };
}
