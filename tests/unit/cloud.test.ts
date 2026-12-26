import { describe, expect, it, vi } from 'vitest';
import fixtureV8 from '../fixtures/save-v8.json';
import {
  asideKey,
  baseOf,
  carriedRun,
  CloudChangedError,
  CURRENT_SCHEMA,
  KEPT_KEY,
  keepCopy,
  memoryStore,
  newProfile,
  pocketBaseCloud,
  progressOf,
  putAside,
  saveProfile,
  SAVES_COLLECTION,
  saveBase,
  score,
  syncProfile,
  type CloudRecord,
  type CloudSlot,
  type CloudStore,
  type KeyValueStore,
  type PocketBaseLike,
  type Profile,
  type SaveRow,
  type SyncOptions,
} from '../../src/save';

function profile(name: string, matches = 0): Profile {
  const p = newProfile();
  if (matches) p.stats.quickPlay = { d1: { played: matches, won: 0 } };
  p.decks.push({ id: 'd1', name, cover: 'ember-spark-imp', cards: ['ember-spark-imp'] });
  p.nextDeckId = 2;
  return p;
}

/** In-memory CloudStore that records its writes. */
function fakeCloud(initial: CloudRecord[] = []) {
  const records = new Map<CloudSlot, CloudRecord>(initial.map((r) => [r.slot, r]));
  const writes: { slot: CloudSlot; updatedAt: number }[] = [];
  const cloud: CloudStore = {
    list: async () => [...records.values()],
    write: async (slot, updatedAt, p) => {
      writes.push({ slot, updatedAt });
      records.set(slot, { slot, updatedAt, data: structuredClone(p) });
    },
  };
  return { cloud, records, writes };
}

const rec = (slot: CloudSlot, updatedAt: number, data: unknown): CloudRecord => ({ slot, updatedAt, data });
const deckName = (p: Profile) => p.decks[0]?.name;

const me = 'user1';
const other = 'user2';
/** Options for someone whose save this browser already holds. */
const mine = (more: Partial<SyncOptions> = {}): SyncOptions => ({ user: me, owner: me, ...more });
const newcomer: SyncOptions = { user: me, owner: null };

async function localStore(p: Profile, savedAt: number, base?: { profile: Profile; savedAt: number }) {
  const store = memoryStore();
  await saveProfile(store, p, savedAt, { owner: me });
  if (base) await saveBase(store, me, baseOf(base));
  return store;
}
const kept = async (store: KeyValueStore) =>
  (((await store.get(KEPT_KEY)) as { user: string; profile: Profile }[] | undefined) ?? []).map(
    (k) => `${k.user}:${deckName(k.profile)}`,
  );
const withRun = (p: Profile, seed: number, choices = 1): Profile => ({
  ...p,
  activeRun: {
    config: { seed, heroId: 'kaela', pool: [], ascension: 0, relics: [] },
    choices: Array.from({ length: choices }, () => ({ t: 'rest' as const })),
    match: null,
  },
});
async function pulled(r: Awaited<ReturnType<typeof syncProfile>>) {
  if (r.action !== 'pulled') throw new Error(`expected a pull, got ${JSON.stringify(r)}`);
  return r;
}

describe('syncProfile', () => {
  it('does nothing with an empty device and an empty cloud', async () => {
    const { cloud, writes } = fakeCloud();
    const r = await syncProfile(memoryStore(), cloud, newcomer);
    expect(r).toEqual({ action: 'none', reason: 'nothing-to-sync' });
    expect(writes).toEqual([]);
  });

  it('pushes the local save to an empty cloud, keeping its change time', async () => {
    const store = await localStore(profile('local'), 1000);
    const { cloud, records } = fakeCloud();
    expect(await syncProfile(store, cloud, newcomer)).toMatchObject({ action: 'pushed', savedAt: 1000 });
    expect(records.get(1)?.updatedAt).toBe(1000);
    expect(deckName(records.get(1)!.data as Profile)).toBe('local');
  });

  it('pushes into the older cloud slot, so the last cloud copy survives', async () => {
    const mid = { profile: profile('mid'), savedAt: 2000 };
    const store = await localStore(profile('new'), 3000, mid);
    const { cloud, records } = fakeCloud([rec(1, 2000, mid.profile), rec(2, 1000, profile('old'))]);
    expect(await syncProfile(store, cloud, mine())).toMatchObject({ action: 'pushed', savedAt: 3000 });
    expect(deckName(records.get(1)!.data as Profile)).toBe('mid');
    expect(deckName(records.get(2)!.data as Profile)).toBe('new');
    // Nobody else had changed the cloud copy, so there is nothing to keep.
    expect(await kept(store)).toEqual([]);
  });

  it('is a no-op when both copies have the same change time', async () => {
    const store = await localStore(profile('same'), 5000);
    const { cloud, writes } = fakeCloud([rec(1, 5000, profile('same'))]);
    expect(await syncProfile(store, cloud, mine())).toMatchObject({ action: 'same', savedAt: 5000 });
    expect(writes).toEqual([]);
  });

  it('pulls a newer cloud copy when nothing was played here since the last sync', async () => {
    const base = { profile: profile('base'), savedAt: 1000 };
    const { cloud, writes } = fakeCloud([rec(2, 2000, profile('cloud'))]);
    const store = await localStore(base.profile, 1000, base);
    const r = await pulled(await syncProfile(store, cloud, mine()));
    expect(deckName(r.copy.profile)).toBe('cloud');
    expect(r).toMatchObject({ copy: { savedAt: 2000 }, base: { at: 2000 }, switched: false });
    expect(writes).toEqual([]);
    // A setting changed here since then doesn't make this copy the newer one, even while playing.
    const later = structuredClone(base.profile);
    later.settings.sound = false;
    await saveProfile(store, later, 9000, { owner: me });
    expect((await syncProfile(store, cloud, mine({ playing: true }))).action).toBe('pulled');
  });

  it('ignores a cloud copy in which only a setting changed', async () => {
    const base = { profile: profile('base'), savedAt: 1000 };
    const store = await localStore(profile('played'), 1500, base);
    const theirs = structuredClone(base.profile);
    theirs.settings.sound = false;
    const { cloud, records } = fakeCloud([rec(1, 2000, theirs)]);
    expect(await syncProfile(store, cloud, mine())).toMatchObject({ action: 'pushed', savedAt: 2001 });
    expect(records.get(2)?.updatedAt).toBe(2001);
    expect(await kept(store)).toEqual([]);
  });

  describe('when both sides have progress', () => {
    const base = { profile: profile('base'), savedAt: 1000 };

    it('the newer one wins, either way round, and a cloud copy that loses is kept', async () => {
      const older = await localStore(profile('local'), 2000, base);
      const first = fakeCloud([rec(1, 3000, profile('cloud'))]);
      expect((await syncProfile(older, first.cloud, mine())).action).toBe('pulled');

      const newer = await localStore(profile('local'), 4000, base);
      const second = fakeCloud([rec(1, 3000, profile('cloud'))]);
      expect(await syncProfile(newer, second.cloud, mine())).toMatchObject({ action: 'pushed', kept: true });
      expect(await kept(newer)).toEqual([`${me}:cloud`]);
    });

    it('without a base (a save from an earlier version), the newer one still wins', async () => {
      const { cloud } = fakeCloud([rec(1, 3000, profile('cloud'))]);
      expect((await syncProfile(await localStore(profile('local'), 2000), cloud, mine())).action).toBe(
        'pulled',
      );
      expect((await syncProfile(await localStore(profile('local'), 4000), cloud, mine())).action).toBe(
        'pushed',
      );
    });

    it('an answer that comes late is compared with the save as it was when asked', async () => {
      const mark = { savedAt: 1000, progress: progressOf(base.profile) };
      const { cloud } = fakeCloud([rec(1, 2000, profile('cloud'))]);
      const store = await localStore(profile('a few taps'), 9000, base);
      expect((await syncProfile(store, cloud, mine({ mark }))).action).toBe('pulled');
    });

    it('an answer that comes very late: the one further along wins', async () => {
      const mark = { savedAt: 1000, progress: progressOf(base.profile) };
      const long = profile('a long session');
      long.stats.quickPlay = { d1: { played: 9, won: 4 } };
      const store = await localStore(long, 9000, base);
      const behind = fakeCloud([rec(1, 2000, profile('cloud'))]);
      expect((await syncProfile(store, behind.cloud, mine({ mark, late: true }))).action).toBe('pushed');
      const ahead = profile('cloud');
      ahead.stats.runs = { kaela: { played: 3, won: 1 } };
      const further = fakeCloud([rec(1, 2000, ahead)]);
      expect((await syncProfile(store, further.cloud, mine({ mark, late: true }))).action).toBe('pulled');
      // Not played at all meanwhile: simply the newer one.
      const idle = await localStore(base.profile, 1000, base);
      expect((await syncProfile(idle, behind.cloud, mine({ mark, late: true }))).action).toBe('pulled');
    });

    it('the one being played wins, even against a clock that runs ahead', async () => {
      const store = await localStore(profile('playing'), 2000, base);
      const { cloud, records } = fakeCloud([rec(1, 1e6, profile('cloud'))]);
      const r = await syncProfile(store, cloud, mine({ playing: true }));
      // It has to be the newest in the cloud too, or no other device would load it.
      expect(r).toMatchObject({ action: 'pushed', savedAt: 1e6 + 1, kept: true });
      expect(records.get(2)?.updatedAt).toBe(1e6 + 1);
    });
  });

  describe('signing in with progress made before', () => {
    it('the copy that is further along wins, not the newer one', async () => {
      const far = profile('cloud');
      far.stats.runs = { kaela: { played: 5, won: 2 } };
      const { cloud } = fakeCloud([rec(1, 2000, far)]);
      const store = await localStore(profile('one deck'), 9000);
      expect((await syncProfile(store, cloud, newcomer)).action).toBe('pulled');

      const further = structuredClone(far);
      further.ascension = { best: 0, unlocked: 1 };
      further.decks[0]!.name = 'local';
      const local = await localStore(further, 1000);
      const r = await syncProfile(local, cloud, newcomer);
      expect(r).toMatchObject({ action: 'pushed', savedAt: 2001, kept: true });
      expect(await kept(local)).toEqual([`${me}:cloud`]);
    });

    it('what was synced here before says nothing about a save without an owner', async () => {
      const synced = { profile: profile('cloud', 5), savedAt: 2000 };
      const store = await localStore(profile('from a code'), 9000, synced);
      const { cloud } = fakeCloud([rec(1, 2000, synced.profile)]);
      expect((await syncProfile(store, cloud, newcomer)).action).toBe('pulled');
    });

    it('a new save never beats one with progress, and the newer of two equals wins', async () => {
      const fresh = await localStore(newProfile(), 9000);
      const { cloud } = fakeCloud([rec(1, 2000, profile('cloud'))]);
      expect((await syncProfile(fresh, cloud, newcomer)).action).toBe('pulled');
      const equal = await localStore(profile('local'), 9000);
      expect((await syncProfile(equal, cloud, newcomer)).action).toBe('pushed');
    });
  });

  describe('someone else signing in', () => {
    it('gets their own cloud save, and nothing is written to it', async () => {
      const store = await localStore(profile('first'), 9000);
      const { cloud, writes } = fakeCloud([rec(1, 2000, profile('second'))]);
      const r = await pulled(await syncProfile(store, cloud, { user: other, owner: me, playing: true }));
      expect(r).toMatchObject({ switched: true, base: { at: 2000 }, copy: { savedAt: 2000 } });
      expect(deckName(r.copy.profile)).toBe('second');
      expect(writes).toEqual([]);
    });

    it('starts anew without one', async () => {
      const store = await localStore(profile('first'), 9000);
      const { cloud, writes } = fakeCloud();
      const r = await pulled(await syncProfile(store, cloud, { user: other, owner: me }));
      expect(r).toMatchObject({ switched: true, base: null });
      expect(r.copy.profile).toEqual(newProfile());
      expect(writes).toEqual([]);
    });

    it('gets back what was put aside for them here when that is newer', async () => {
      const store = await localStore(profile('first'), 9000);
      await putAside(store, other, { profile: profile('aside'), savedAt: 3000 });
      expect(store.data[asideKey(other)]).toMatchObject({ savedAt: 3000 });
      const { cloud } = fakeCloud([rec(1, 2000, profile('second'))]);
      const r = await pulled(await syncProfile(store, cloud, { user: other, owner: me }));
      expect(deckName(r.copy.profile)).toBe('aside');
      expect(r.base).toBeNull();
    });
  });

  it('pulls into a device with no save, or a damaged one', async () => {
    const { cloud } = fakeCloud([rec(1, 2000, profile('cloud'))]);
    expect((await syncProfile(memoryStore(), cloud, newcomer)).action).toBe('pulled');
    const damaged = memoryStore({ 'save-slot-a': { seq: 1, json: '{', checksum: 'x' } });
    expect((await syncProfile(damaged, cloud, newcomer)).action).toBe('pulled');
  });

  it('loads the cloud copy when the newest local slot is damaged and an older one was used', async () => {
    const base = { profile: profile('newest'), savedAt: 2000 };
    const store = await localStore(profile('older'), 1000, base);
    const { cloud } = fakeCloud([rec(1, 2000, base.profile)]);
    expect((await syncProfile(store, cloud, mine())).action).toBe('pulled');
  });

  it('treats a save from before sync existed (no change time) as older than any cloud copy', async () => {
    const store = await localStore(profile('legacy'), 1000);
    delete (store.data['save-slot-a'] as { savedAt?: number }).savedAt;
    const { cloud } = fakeCloud([rec(1, 1, profile('cloud'))]);
    expect((await syncProfile(store, cloud, mine())).action).toBe('pulled');
  });

  it('ignores unreadable cloud records and overwrites them on the next push', async () => {
    const store = await localStore(profile('local'), 1000);
    const junk = { schemaVersion: CURRENT_SCHEMA, decks: 'nope' };
    const { cloud, records } = fakeCloud([rec(1, 9000, junk), rec(2, 500, profile('older'))]);
    // The junk record is newer by time but never loaded; the local save is newer than the readable one.
    expect(await syncProfile(store, cloud, mine())).toMatchObject({ action: 'pushed', savedAt: 1000 });
    expect(deckName(records.get(1)!.data as Profile)).toBe('local');
    expect(deckName(records.get(2)!.data as Profile)).toBe('older');
  });

  it('does nothing with only unreadable cloud records and an empty device', async () => {
    const { cloud } = fakeCloud([rec(1, 9000, 'garbage'), rec(2, 1, null)]);
    expect(await syncProfile(memoryStore(), cloud, newcomer)).toEqual({
      action: 'none',
      reason: 'nothing-to-sync',
    });
  });

  it('migrates an older-schema cloud copy before using it', async () => {
    const { cloud } = fakeCloud([rec(1, 2000, fixtureV8)]);
    const r = await pulled(await syncProfile(memoryStore(), cloud, newcomer));
    expect(r.copy.profile.schemaVersion).toBe(CURRENT_SCHEMA);
  });

  it('leaves a copy from a newer version of the game alone', async () => {
    const store = await localStore(profile('local'), 9999);
    const { cloud, writes } = fakeCloud([rec(1, 5000, { schemaVersion: CURRENT_SCHEMA + 1 })]);
    expect(await syncProfile(store, cloud, mine())).toEqual({ action: 'none', reason: 'app-outdated' });
    expect(writes).toEqual([]);
  });

  it('prefers an unreadable slot as the push target', async () => {
    const store = await localStore(profile('local'), 3000);
    const { cloud, records } = fakeCloud([rec(1, 1000, profile('old')), rec(2, 2000, 'garbage')]);
    await syncProfile(store, cloud, mine());
    expect(deckName(records.get(1)!.data as Profile)).toBe('old');
    expect(deckName(records.get(2)!.data as Profile)).toBe('local');
  });
});

describe('an unfinished run', () => {
  const base = baseOf({ profile: withRun(profile('base'), 1), savedAt: 1 });

  it('moves to the winner when that has none', async () => {
    const run = withRun(profile('loser'), 2);
    expect(carriedRun(profile('winner'), run, base, true)).toBe(run.activeRun);
    expect(carriedRun(profile('winner'), profile('loser'), base, true)).toBeNull();
    expect(carriedRun(withRun(profile('winner'), 3), run, base, true)).toBeNull();
  });

  it('does not come back when the winner has finished it, or may have', () => {
    expect(carriedRun(profile('winner'), withRun(profile('loser'), 1, 5), base, true)).toBeNull();
    expect(carriedRun(profile('winner'), withRun(profile('loser'), 2), null, false)).toBeNull();
  });

  it('is handed over when the local save wins', async () => {
    const further = profile('local');
    further.stats.runs = { kaela: { played: 1, won: 0 } };
    const store = await localStore(further, 1000);
    const { cloud } = fakeCloud([rec(1, 2000, withRun(profile('cloud'), 7))]);
    const r = await syncProfile(store, cloud, newcomer);
    expect(r).toMatchObject({ action: 'pushed', run: { config: { seed: 7 } } });
  });

  it('counts for less than a finished one', () => {
    const finished = profile('x');
    finished.stats.runs = { kaela: { played: 1, won: 0 } };
    expect(score(finished)).toBeGreaterThan(score(withRun(profile('x'), 1, 60)));
  });
});

describe('kept copies', () => {
  it('keeps the last ten, newest first, and the same progress once', async () => {
    const store = memoryStore();
    for (let i = 0; i < 12; i++) await keepCopy(store, me, { profile: profile(`p${i}`), savedAt: i });
    await keepCopy(store, me, { profile: profile('p11'), savedAt: 99 });
    const names = await kept(store);
    expect(names).toHaveLength(10);
    expect(names.slice(0, 2)).toEqual([`${me}:p11`, `${me}:p10`]);
  });
});

describe('pocketBaseCloud', () => {
  const refused = (status: number) => Object.assign(new Error('refused'), { status });
  function mockPb(rows: SaveRow[], opts: { create?: () => never; update?: () => never } = {}) {
    const calls = { create: vi.fn(), update: vi.fn(), list: vi.fn() };
    const pb: PocketBaseLike = {
      filter: (raw, params) => raw.replace('{:user}', JSON.stringify(params.user)),
      collection: (name) => {
        expect(name).toBe(SAVES_COLLECTION);
        return {
          getFullList: async (options) => {
            calls.list(options);
            return rows.map((r) => ({ ...r }));
          },
          create: async (body) => {
            calls.create(body);
            opts.create?.();
            return { id: 'new', slot: body.slot as number, updatedAt: 0, data: body.data };
          },
          update: async (id, body) => {
            calls.update(id, body);
            opts.update?.();
            return { id, slot: body.slot as number, updatedAt: 0, data: body.data };
          },
        };
      },
    };
    return { pb, calls };
  }

  it("asks for this person's rows by id, and ignores unknown slots", async () => {
    const { pb, calls } = mockPb([
      { id: 'a', slot: 1, updatedAt: 10, data: { x: 1 } },
      { id: 'b', slot: 7, updatedAt: 20, data: {} },
    ]);
    expect(await pocketBaseCloud(pb, me).list()).toEqual([{ slot: 1, updatedAt: 10, data: { x: 1 } }]);
    expect(calls.list).toHaveBeenCalledWith({ filter: 'user = "user1"' });
  });

  it('creates a missing slot for this person', async () => {
    const { pb, calls } = mockPb([]);
    const cloud = pocketBaseCloud(pb, me);
    await cloud.list();
    await cloud.write(1, 5, newProfile());
    expect(calls.create).toHaveBeenCalledWith(
      expect.objectContaining({ user: me, slot: 1, updatedAt: 5, schemaVersion: CURRENT_SCHEMA }),
    );
  });

  it('updates an existing slot found by list()', async () => {
    const { pb, calls } = mockPb([{ id: 'row2', slot: 2, updatedAt: 1, data: {} }]);
    const cloud = pocketBaseCloud(pb, me);
    await cloud.list();
    await cloud.write(2, 9, newProfile());
    expect(calls.update).toHaveBeenCalledWith('row2', expect.objectContaining({ updatedAt: 9 }));
    expect(calls.create).not.toHaveBeenCalled();
  });

  it('never overwrites a slot that another device made or removed meanwhile', async () => {
    const rows: SaveRow[] = [];
    const { pb, calls } = mockPb(rows, {
      create: () => {
        rows.push({ id: 'raced', slot: 1, updatedAt: 1, data: {} });
        throw refused(400);
      },
      update: () => {
        rows.length = 0;
        throw refused(404);
      },
    });
    const cloud = pocketBaseCloud(pb, me);
    await cloud.list();
    await expect(cloud.write(1, 9, newProfile())).rejects.toThrow(CloudChangedError);
    expect(calls.update).not.toHaveBeenCalled();
    await expect(cloud.write(1, 9, newProfile())).rejects.toThrow(CloudChangedError);
  });

  it('passes on any other refusal', async () => {
    for (const status of [400, 401, 0]) {
      const { pb } = mockPb([], {
        create: () => {
          throw refused(status);
        },
      });
      await expect(pocketBaseCloud(pb, me).write(1, 1, newProfile())).rejects.toMatchObject({ status });
    }
  });
});
