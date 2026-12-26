// The PocketBase side of cloud sync: maps CloudStore onto the `spellfall_saves` collection (one record per user and
// slot; see pocketbase/migrations). The client is typed structurally so tests can pass a mock and the game only
// loads the real SDK when cloud saves are in the build and someone is signed in.
import { CloudChangedError, type CloudRecord, type CloudSlot, type CloudStore } from './cloud';
import { CURRENT_SCHEMA, type Profile } from './profile';

export const SAVES_COLLECTION = 'spellfall_saves';

export interface SaveRow {
  id: string;
  slot: number;
  updatedAt: number;
  data: unknown;
}

/** The part of the PocketBase SDK client that sync uses. */
export interface PocketBaseLike {
  filter(raw: string, params: Record<string, unknown>): string;
  collection(name: string): {
    getFullList(options: { filter: string }): Promise<SaveRow[]>;
    create(body: Record<string, unknown>): Promise<SaveRow>;
    update(id: string, body: Record<string, unknown>): Promise<SaveRow>;
  };
}

/** The saves of the person with this id. The sign-in is a cookie, which can become someone else's at any time. */
export function pocketBaseCloud(pb: PocketBaseLike, user: string): CloudStore {
  const rows = () => pb.collection(SAVES_COLLECTION);
  // Record ids by slot, remembered from the last list() so a write is a plain update.
  const ids = new Map<number, string>();
  const refresh = async () => {
    const list = await rows().getFullList({ filter: pb.filter('user = {:user}', { user }) });
    ids.clear();
    for (const r of list) ids.set(r.slot, r.id);
    return list;
  };

  return {
    async list(): Promise<CloudRecord[]> {
      return (await refresh())
        .filter((r) => r.slot === 1 || r.slot === 2)
        .map((r) => ({ slot: r.slot as CloudSlot, updatedAt: r.updatedAt, data: r.data }));
    },
    async write(slot, updatedAt, profile: Profile) {
      const body = { slot, updatedAt, schemaVersion: CURRENT_SCHEMA, data: profile };
      const existing = ids.get(slot);
      try {
        if (existing) await rows().update(existing, body);
        else await rows().create({ ...body, user });
      } catch (err) {
        // Another device may have made this slot since list() (the unique (user, slot) index refuses a second one),
        // or the record may be gone. Look at what is there now rather than overwrite it.
        const status = (err as { status?: number }).status;
        if (status !== 400 && status !== 404) throw err;
        await refresh();
        if (ids.get(slot) !== existing) throw new CloudChangedError('The cloud save changed', { cause: err });
        throw err;
      }
    },
  };
}
