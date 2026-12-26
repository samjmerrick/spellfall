import { create } from 'zustand';
import type { Difficulty } from '../ai';
import { PREBUILT_DECKS, type DeckDef } from '../rules';
import {
  idbStore,
  importSaveCode,
  loadProfile,
  memoryStore,
  newProfile,
  requestPersistence,
  saveProfile,
  MAX_SAVED_DECKS,
  type KeyValueStore,
  type PersistStatus,
  type Profile,
  type SavedDeck,
} from '../save';
import { useDuel } from './duel/store';
import { useRun } from './runStore';

export type Screen =
  | 'loading'
  | 'corrupt'
  | 'menu'
  | 'quickplay'
  | 'decks'
  | 'builder'
  | 'collection'
  | 'settings'
  | 'stats'
  | 'duel'
  | 'runStart'
  | 'run'
  | 'runSummary';

/** A deck the player can pick for Quick Play: pre-built or saved. */
export interface DeckChoice {
  id: string;
  name: string;
  cover: string;
  cards: string[];
  prebuilt: boolean;
}

export interface Draft {
  /** Saved deck being edited, or null for a new deck. */
  id: string | null;
  name: string;
  cover: string | null;
  cards: string[];
}

interface AppStore {
  screen: Screen;
  profile: Profile;
  persist: PersistStatus | null;
  storageWorks: boolean;
  /** True when the newest save slot was damaged and an older one was loaded. */
  fellBack: boolean;
  corruptRaw: unknown;
  /** Something that happened to the save, shown on the menu until the player moves on. */
  notice: string | null;
  draft: Draft | null;
  quickPlay: { deckId: string; difficulty: Difficulty };

  boot(): Promise<void>;
  go(screen: Screen): void;
  update(f: (p: Profile) => Profile): void;
  /** Changes some settings and autosaves. */
  setSettings(change: Partial<Profile['settings']>): void;
  /** Marks the iOS home-screen tip as seen. Autosaves. */
  dismissIosTip(): void;
  newDraft(from?: DeckChoice): void;
  editDeck(id: string): void;
  setDraft(d: Draft): void;
  saveDraft(): string | null;
  deleteDeck(id: string): void;
  recordQuickPlay(deckId: string, outcome: 'win' | 'loss' | 'draw'): void;
  setQuickPlay(q: Partial<AppStore['quickPlay']>): void;
  importSave(code: string): Promise<void>;
  resetProfile(): void;
}

let store: KeyValueStore = idbStore;
let writing: Promise<unknown> = Promise.resolve();
/** Sequence number of the save this page last read or wrote. A higher one in the store is another tab's. */
let seq = -1;
/** Goes up when the profile is replaced from outside, so that older writes still waiting are dropped. */
let generation = 0;

/** The local save as cloud sync sees it: when it last changed, whose it is, and whether someone is signed in. */
export const save: { savedAt: number; owner: string | null; signedIn: boolean } = {
  savedAt: 0,
  owner: null,
  signedIn: false,
};

/** The store the profile is saved in (IndexedDB, or memory when that is unavailable). Cloud sync reads it. */
export const getStore = () => store;

/** One tab at a time (where the browser has locks: on https and localhost). */
const locked = <T>(f: () => Promise<T>): Promise<T> =>
  navigator.locks ? navigator.locks.request('spellfall-save', f) : f();

/**
 * Serialises writes so two autosaves never interleave. `savedAt` is the change time for cloud sync: left out it is
 * now (and always later than the save it follows, whatever the clock says); a profile pulled from the cloud passes the
 * cloud copy's time. When another tab has saved since, that save is loaded instead of being overwritten.
 */
export function persistProfile(profile: Profile, savedAt?: number) {
  save.savedAt = savedAt ?? Math.max(Date.now(), save.savedAt + 1);
  const { savedAt: at, owner } = save;
  const from = generation;
  writing = writing
    .then(() =>
      locked(async () => {
        if (from !== generation) return;
        const written = await saveProfile(store, profile, at, { owner, after: seq });
        if (written) seq = written.seq;
        else await loadFromOtherTab();
      }),
    )
    .catch((err: unknown) => console.warn('Save failed', err));
  return writing;
}

/** Waits for pending saves (used by tests and before reloads). */
export function flushSaves(): Promise<unknown> {
  return writing;
}

/** Picks up what another tab has saved, if anything. Tabs share one save, and the one in use keeps it. */
export function checkOtherTabs(): Promise<unknown> {
  writing = writing
    .then(() => locked(loadFromOtherTab))
    .catch((err: unknown) => console.warn('Save could not be read', err));
  return writing;
}

async function loadFromOtherTab() {
  const found = await loadProfile(store);
  if (found.status !== 'ok' || found.seq === seq) return;
  seq = found.seq;
  save.savedAt = found.savedAt;
  save.owner = found.owner;
  if (showProfile(found.profile))
    useApp.setState({ notice: 'You played in another tab, so this one has loaded that save.' });
}

/**
 * Replaces the profile on screen (it doesn't save it). A run in progress belongs to the old profile, so unless the new
 * one has the same run at the same point it is closed. Returns whether that interrupted the player.
 */
export function showProfile(profile: Profile, someoneElse = false): boolean {
  generation += 1;
  const { screen, draft, profile: old, quickPlay } = useApp.getState();
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const deck = (p: Profile) => p.decks.find((d) => d.id === draft?.id);
  const sameRun = !someoneElse && same(old.activeRun, profile.activeRun);
  const inRunMatch = screen === 'duel' && useDuel.getState().mode === 'run';
  const interrupts =
    someoneElse ||
    screen === 'corrupt' ||
    (!sameRun && (screen === 'run' || screen === 'runStart' || inRunMatch));
  if (!sameRun) {
    useRun.setState({ run: null });
    if (inRunMatch || someoneElse) useDuel.getState().stop();
  }
  useApp.setState({
    profile,
    fellBack: false,
    corruptRaw: null,
    screen: interrupts ? 'menu' : screen,
    // A deck being edited that isn't the same in this profile is saved as a new one, never over another deck.
    draft: someoneElse ? null : draft && { ...draft, id: same(deck(old), deck(profile)) ? draft.id : null },
    quickPlay: deckChoices(profile).some((d) => d.id === quickPlay.deckId)
      ? quickPlay
      : { ...quickPlay, deckId: PREBUILT_DECKS[0]!.id },
  });
  return interrupts;
}

let watching = false;
function watchOtherTabs() {
  if (watching) return;
  watching = true;
  window.addEventListener('focus', () => void checkOtherTabs());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void checkOtherTabs();
  });
}

export function deckChoices(profile: Profile): DeckChoice[] {
  return [
    ...PREBUILT_DECKS.map((d: DeckDef) => ({ ...d, prebuilt: true })),
    ...profile.decks.map((d: SavedDeck) => ({ ...d, prebuilt: false })),
  ];
}

export const useApp = create<AppStore>((set, get) => ({
  screen: 'loading',
  profile: newProfile(),
  persist: null,
  storageWorks: true,
  fellBack: false,
  corruptRaw: null,
  notice: null,
  draft: null,
  quickPlay: { deckId: PREBUILT_DECKS[0]!.id, difficulty: 'normal' },

  async boot() {
    let result;
    try {
      result = await loadProfile(store);
    } catch {
      // IndexedDB unavailable (e.g. some private modes): play on with an in-memory save.
      store = memoryStore();
      set({ storageWorks: false });
      result = await loadProfile(store);
    }
    if (result.status === 'corrupt') {
      set({ screen: 'corrupt', corruptRaw: result.raw });
    } else if (result.status === 'ok') {
      seq = result.seq;
      save.savedAt = result.savedAt;
      save.owner = result.owner;
      set({ screen: 'menu', profile: result.profile, fellBack: result.fellBack });
    } else {
      const profile = newProfile();
      set({ screen: 'menu', profile });
      void persistProfile(profile);
    }
    watchOtherTabs();
    set({ persist: await requestPersistence() });
  },

  go: (screen) =>
    set((s) => ({ screen, notice: s.screen === 'menu' && screen !== 'menu' ? null : s.notice })),

  update(f) {
    const profile = f(get().profile);
    set({ profile });
    void persistProfile(profile);
  },

  setSettings(change) {
    get().update((p) => ({ ...p, settings: { ...p.settings, ...change } }));
  },

  dismissIosTip() {
    get().update((p) => ({ ...p, iosTipSeen: true }));
  },

  newDraft(from) {
    if (get().profile.decks.length >= MAX_SAVED_DECKS) return;
    set({
      draft: from
        ? { id: null, name: `${from.name} copy`.slice(0, 24), cover: from.cover, cards: [...from.cards] }
        : { id: null, name: 'New deck', cover: null, cards: [] },
      screen: 'builder',
    });
  },

  editDeck(id) {
    const deck = get().profile.decks.find((d) => d.id === id);
    if (!deck) return;
    set({ draft: { id, name: deck.name, cover: deck.cover, cards: [...deck.cards] }, screen: 'builder' });
  },

  setDraft: (draft) => set({ draft }),

  /** Saves the draft as a deck (caller checks legality first). Returns the deck id. */
  saveDraft() {
    const { draft } = get();
    if (!draft || draft.cards.length === 0) return null;
    const cover = draft.cover && draft.cards.includes(draft.cover) ? draft.cover : draft.cards[0]!;
    const name = draft.name.trim().slice(0, 24) || 'Untitled deck';
    let id = draft.id;
    get().update((p) => {
      if (id) {
        return {
          ...p,
          decks: p.decks.map((d) => (d.id === id ? { ...d, name, cover, cards: [...draft.cards] } : d)),
        };
      }
      if (p.decks.length >= MAX_SAVED_DECKS) return p;
      id = `d${p.nextDeckId}`;
      return {
        ...p,
        nextDeckId: p.nextDeckId + 1,
        decks: [...p.decks, { id, name, cover, cards: [...draft.cards] }],
      };
    });
    set({ draft: null, screen: 'decks' });
    return id;
  },

  deleteDeck(id) {
    get().update((p) => ({ ...p, decks: p.decks.filter((d) => d.id !== id) }));
    if (get().quickPlay.deckId === id)
      set({ quickPlay: { ...get().quickPlay, deckId: PREBUILT_DECKS[0]!.id } });
  },

  recordQuickPlay(deckId, outcome) {
    get().update((p) => {
      const prev = p.stats.quickPlay[deckId] ?? { played: 0, won: 0 };
      return {
        ...p,
        stats: {
          ...p.stats,
          quickPlay: {
            ...p.stats.quickPlay,
            [deckId]: { played: prev.played + 1, won: prev.won + (outcome === 'win' ? 1 : 0) },
          },
        },
      };
    });
  },

  setQuickPlay: (q) => set({ quickPlay: { ...get().quickPlay, ...q } }),

  async importSave(code) {
    const profile = await importSaveCode(code);
    // Signed out, this isn't a change to the last person's save.
    if (!save.signedIn) save.owner = null;
    // Write before leaving Settings, so a reload straight after the menu appears never finds the old profile.
    await persistProfile(profile);
    set({ profile, screen: 'menu', fellBack: false });
  },

  resetProfile() {
    const broken = get().corruptRaw;
    // Keep unreadable saves under a separate key so they can still be exported or recovered.
    if (broken) void store.set(`save-broken-${Date.now()}`, broken);
    save.owner = null;
    const profile = newProfile();
    set({ profile, screen: 'menu', corruptRaw: null, fellBack: false });
    void persistProfile(profile);
  },
}));
