// Optional cloud saves, UI side. Only builds with CLOUD_SAVES=1 run any of this. The game never waits for it: it plays
// and saves locally exactly as when signed out. The page never holds a sign-in: that is a cookie, which the server at
// /auth/ sets and no script can read (see src/vendor/session). Which copy wins is decided in src/save/cloud.ts.
import { create } from 'zustand';
import {
  carriedRun,
  CloudChangedError,
  keepCopy,
  loadBase,
  pocketBaseCloud,
  progressOf,
  putAside,
  saveBase,
  syncProfile,
  worthKeeping,
  type ActiveRun,
  type Mark,
  type SyncResult,
} from '../save';
import { goToSignIn, who, type Account } from '../vendor/session/browser.js';
import { checkOtherTabs, flushSaves, getStore, persistProfile, save, showProfile, useApp } from './app';

type PocketBaseClient = import('pocketbase').default;

export type CloudStatus = 'idle' | 'syncing' | 'synced' | 'offline' | 'error' | 'app-outdated';

interface CloudState {
  /** The server has answered, or someone was signed in here when it last did. */
  available: boolean;
  /** Email of the signed-in account, or null. */
  user: string | null;
  status: CloudStatus;
  /** Shown under the buttons: what the last sync did, or what went wrong. */
  message: string | null;
}

export const useCloud = create<CloudState>(() => ({
  available: false,
  user: null,
  status: 'idle',
  message: null,
}));

const PUSH_DELAY_MS = 4000;
const RETRY_MS = 30_000;
/** How long after the first try an answer still counts as "on load" (see SyncOptions.mark). */
const LATE_MS = 60_000;
/** The id of the person signed in here, kept to notice that a sign-in has ended while the game was closed. */
const SIGNED_IN_KEY = 'cloud-signed-in';

const ENDED =
  'Your sign-in has ended. Your progress is saved on this device only until you sign in again (Settings, Cloud save).';
const OFFLINE = 'Offline: your save is safe on this device and will sync later.';

let clientPromise: Promise<PocketBaseClient> | undefined;
function client(): Promise<PocketBaseClient> {
  // PocketBase at the root of this origin, wherever the game's own folder is. The empty store matters: the SDK's
  // default one would send a token that an older version, or another game here, left in localStorage.
  clientPromise ??= import('pocketbase').then(({ default: PocketBase, BaseAuthStore }) =>
    new PocketBase('/', new BaseAuthStore()).autoCancellation(false),
  );
  clientPromise.catch(() => (clientPromise = undefined));
  return clientPromise;
}

let account: Account | null = null;
let running: Promise<void> | null = null;
let again: { playing: boolean } | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
/** The local save when an answer was first wanted; null when nothing is outstanding. */
let asked: { at: number; mark: Mark } | null = null;

/**
 * One sync at a time; a request that arrives meanwhile runs afterwards. `playing` is for a sync that follows a change
 * made here, as opposed to one on opening the game or coming back to it.
 */
export function syncNow(playing = false): Promise<void> {
  if (running) {
    again = { playing: playing && (again?.playing ?? true) };
    return running;
  }
  clearTimeout(timer);
  running = runSync(playing).finally(() => {
    running = null;
    if (again) {
      const next = again;
      again = null;
      void syncNow(next.playing);
    }
  });
  return running;
}

function syncLater(ms: number, playing: boolean) {
  clearTimeout(timer);
  timer = setTimeout(() => void syncNow(playing), ms);
}

async function runSync(playing: boolean) {
  const first = asked === null;
  asked ??= {
    at: Date.now(),
    mark: { savedAt: save.savedAt, progress: progressOf(useApp.getState().profile) },
  };
  try {
    // A page being hidden may only have time for a request or two, so don't ask again who is signed in.
    if (!account || document.visibilityState === 'visible') account = await who();
    if (!account) return await signedOut();
    save.signedIn = true;
    useCloud.setState({ available: true, user: account.email || account.name || account.id });
    if (account.offline) return offline();
    useCloud.setState({ status: 'syncing', message: null });
    const user = account.id;
    await getStore().set(SIGNED_IN_KEY, user);
    const pb = await client();
    await checkOtherTabs();
    const before = useApp.getState().profile;
    const result = await syncProfile(getStore(), pocketBaseCloud(pb, user), {
      user,
      owner: save.owner,
      ...(playing && first ? { playing } : { mark: asked.mark, late: Date.now() - asked.at > LATE_MS }),
    });
    await apply(result, user, before);
    asked = null;
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (status === 401) return signedOut();
    if (err instanceof CloudChangedError) return syncLater(0, playing);
    // No answer: an unreachable server, a proxy in front of one that is down, or one asked too often.
    if (err instanceof TypeError || status === 0 || status === 429 || (status ?? 0) >= 500 || !account)
      return offline();
    useCloud.setState({
      status: 'error',
      message: err instanceof Error ? err.message : 'Cloud sync failed.',
    });
  }
}

function offline() {
  useCloud.setState({ status: 'offline', message: OFFLINE });
  syncLater(RETRY_MS, false);
}

/** Nobody is signed in. Says so when someone was. */
async function signedOut() {
  account = null;
  asked = null;
  save.signedIn = false;
  clearTimeout(timer);
  const ended = !!useCloud.getState().user || !!(await getStore().get(SIGNED_IN_KEY));
  await getStore().set(SIGNED_IN_KEY, null);
  if (ended) {
    useCloud.setState({ available: true, user: null, status: 'idle', message: ENDED });
    useApp.setState({ notice: ENDED });
  } else useCloud.setState((s) => ({ available: true, user: null, status: 'idle', message: s.message }));
}

/** Stores and shows what a sync came to. `before` is the profile it started from: the player may have moved on since. */
async function apply(result: SyncResult, user: string, before: unknown) {
  const store = getStore();
  if (result.action === 'none') {
    return useCloud.setState(
      result.reason === 'app-outdated'
        ? {
            status: 'app-outdated',
            message: 'The cloud save is from a newer version of the game. Reload to update.',
          }
        : { status: 'synced', message: 'Up to date.' },
    );
  }
  if (result.action !== 'pulled') {
    const { profile } = useApp.getState();
    const savedAt = profile === before ? result.savedAt : Math.max(save.savedAt, result.savedAt + 1);
    if (save.owner !== user || save.savedAt !== savedAt) {
      save.owner = user;
      await persistProfile(profile, savedAt);
    }
    addRun(result.run);
    return useCloud.setState({
      status: 'synced',
      message:
        result.action === 'same'
          ? 'Up to date.'
          : result.kept
            ? 'Saved to the cloud. It had other progress, which is kept as a backup in this browser.'
            : 'Saved to the cloud.',
    });
  }

  // Put what is on screen somewhere safe first, however much has changed since the question was asked.
  const { profile } = result.copy;
  const base = save.owner === null ? null : await loadBase(store, user);
  let old;
  let kept = false;
  do {
    old = useApp.getState().profile;
    const copy = { profile: old, savedAt: save.savedAt };
    if (result.switched) await putAside(store, save.owner!, copy);
    else if (worthKeeping(old, profile, base)) {
      await keepCopy(store, user, copy);
      kept = true;
    }
  } while (useApp.getState().profile !== old);
  const { corruptRaw } = useApp.getState();
  if (corruptRaw) await store.set(`save-broken-${Date.now()}`, corruptRaw);

  const run = result.switched ? null : carriedRun(profile, old, base, result.known);
  save.owner = user;
  const interrupted = showProfile(profile, result.switched);
  await persistProfile(profile, result.copy.savedAt);
  // Unless another tab got in between: then the next sync has to look at its save first.
  if (result.base && useApp.getState().profile === profile) await saveBase(store, user, result.base);
  addRun(run);
  const message = result.switched
    ? 'The save in this browser was another player’s, so it has been put aside for them.'
    : kept
      ? 'Loaded a newer save from the cloud. The one on this device is kept as a backup in this browser.'
      : 'Loaded a newer save from the cloud.';
  useCloud.setState({ status: 'synced', message });
  if (interrupted || kept) useApp.setState({ notice: message });
  // Someone's own save that was put aside here may be newer than the cloud's.
  if (!result.base) syncLater(0, false);
}

/** Carries on an unfinished run from the copy that lost, when the one that won has none. */
function addRun(run: ActiveRun | null) {
  if (run) useApp.getState().update((p) => (p.activeRun ? p : { ...p, activeRun: run }));
}

export async function signIn() {
  await flushSaves();
  goToSignIn();
}

/** Signs out and stays in the game, unlike session's own signOut(), which leaves for the sign-in page. */
export async function signOut() {
  clearTimeout(timer);
  await syncNow(true); // so that the last few seconds of play are in the account
  try {
    const res = await fetch('/auth/sign-out', { method: 'POST' });
    if (!res.ok) throw new Error(String(res.status));
  } catch {
    useCloud.setState({ status: 'error', message: 'Signing out didn’t work. Try again.' });
    return;
  }
  clearTimeout(timer);
  account = null;
  save.signedIn = false;
  await getStore().set(SIGNED_IN_KEY, null);
  // The local save stays exactly as it is.
  useCloud.setState({ user: null, status: 'idle', message: 'Signed out. Your save stays on this device.' });
  await who().catch(() => null); // forgets who was signed in, for when the server can't be reached
}

/** Whose save this is, for one last synced by a version that kept the sign-in in localStorage. Only the id is used. */
function earlierOwner(): string | null {
  try {
    const auth = JSON.parse(localStorage.getItem('pocketbase_auth') ?? 'null');
    return (auth?.record ?? auth?.model)?.id ?? null;
  } catch {
    return null;
  }
}

/** Call once after the game has booted. Signed-out players cost one request, to find that out. */
let started = false;
export async function initCloud() {
  if (started) return;
  started = true;
  // After a local change, push in the background.
  useApp.subscribe((state, prev) => {
    if (state.profile !== prev.profile && useCloud.getState().user) syncLater(PUSH_DELAY_MS, true);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void syncNow();
    else if (useCloud.getState().user) void syncNow(true);
  });
  window.addEventListener('online', () => void syncNow());
  const signedIn = await getStore().get(SIGNED_IN_KEY);
  save.signedIn = !!signedIn;
  if (signedIn === undefined) save.owner ??= earlierOwner();
  await syncNow();
}
