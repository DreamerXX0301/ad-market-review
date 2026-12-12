import { useSyncExternalStore } from "react";
import type { Row } from "../../lib/api";

type Kind = "stock" | "sector";
export type DraftVersion = { index: number; item: Row; removed: boolean };
const drafts: Record<Kind, DraftVersion[]> = { stock: [], sector: [] };
const listeners = new Set<() => void>();
function subscribe(callback: () => void) {
  listeners.add(callback);
  return () => {
    listeners.delete(callback);
  };
}
/** Within this document only. No browser storage or submission on navigation. */
export function usePageDrafts(kind: Kind) {
  const versions = useSyncExternalStore(subscribe, () => drafts[kind]);
  const update = (change: (old: DraftVersion[]) => DraftVersion[]) => {
    drafts[kind] = change(drafts[kind]);
    listeners.forEach((cb) => cb());
  };
  return [versions, update] as const;
}
