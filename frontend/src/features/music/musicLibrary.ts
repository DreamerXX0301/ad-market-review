import type { LocalTrack } from "./music";

const database = "workbench-background-music";
const storeName = "songs";
type Index = { revision: number; ids: string[] };

// Only a deliberate change to a remembered list writes files. The revision
// prevents an older tab from silently putting back songs the user removed.
export async function library(change?: {
  revision: number;
  tracks: LocalTrack[];
}) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(database, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise<{ revision: number; files: File[] }>(
      (resolve, reject) => {
        const tx = db.transaction(storeName, change ? "readwrite" : "readonly");
        const store = tx.objectStore(storeName);
        const index = store.get("index");
        const files: File[] = [];
        let revision = 0;
        index.onsuccess = () => {
          const previous: Index = index.result ?? { revision: 0, ids: [] };
          revision = previous.revision;
          if (!change) {
            for (const id of previous.ids) {
              const song = store.get(id);
              song.onsuccess = () => {
                if (song.result instanceof File) files.push(song.result);
              };
            }
            return;
          }
          if (change.revision !== revision) {
            tx.abort();
            return;
          }
          const ids = new Set(change.tracks.map((track) => track.id));
          const saved = new Set(previous.ids);
          for (const id of saved) if (!ids.has(id)) store.delete(id);
          for (const track of change.tracks)
            if (!saved.has(track.id)) store.put(track.file, track.id);
          store.put({ revision: ++revision, ids: [...ids] }, "index");
        };
        tx.oncomplete = () => resolve({ revision, files });
        tx.onabort = () => reject(tx.error ?? new Error("changed"));
      },
    );
  } finally {
    db.close();
  }
}
