import { useEffect, useRef } from "react";

type Reader = { loading: boolean; reload: () => void; error?: string };
type Revision = { date: string; revision: string };
export type MonitorRefreshOptions = {
  active: boolean;
  view: string;
  day: string;
  coreDate: string;
  overviewRevision?: string;
  revision: Reader & { data: Revision | null };
  overview: Reader;
  events: Reader;
  boards: Reader;
  core: Reader;
};
type ReadKey = "revision" | "overview" | "events" | "boards" | "core";
export const MONITOR_REVISION_POLL_MS = 5_000;
const DETAIL_RECHECK_MS = 30_000;
const OVERVIEW_RECHECK_MS = 120_000;

// Keep refresh intent outside React state: a slow read finishes before a newer
// receipt is read, rather than being aborted by each polling tick.
export function createMonitorRefreshController(
  now: () => number,
  isVisible: () => boolean,
) {
  let current: MonitorRefreshOptions | null = null;
  let lastRevision = "";
  let context = "";
  let detailCheckedAt = now();
  let overviewCheckedAt = now();
  let lastWakeAt = -Infinity;
  const pending = new Set<ReadKey>();
  const issuedAt = new Map<ReadKey, number>();

  const available = () => current?.active && isVisible();
  const queueDetails = () => {
    if (!current?.day) return;
    const sourceDay = current.revision.data?.date || current.day;
    if (sourceDay === current.day && ["events", "heat"].includes(current.view))
      pending.add("events");
    if (sourceDay === current.day && current.view === "boards")
      pending.add("boards");
    if (
      current.view === "core" &&
      (!current.coreDate || current.coreDate === sourceDay)
    )
      pending.add("core");
    detailCheckedAt = now();
  };
  const flush = () => {
    if (!available() || !current) return;
    for (const key of pending) {
      const reader = current[key];
      // Browser focus and visibility can arrive together before React commits
      // loading=true. Coalesce that burst without losing a newer refresh intent.
      if (reader.loading || now() - (issuedAt.get(key) ?? -Infinity) < 1_000)
        continue;
      pending.delete(key);
      issuedAt.set(key, now());
      if (key === "overview") overviewCheckedAt = now();
      reader.reload();
    }
  };
  const wake = () => {
    if (!available() || now() - lastWakeAt < 1_000) return;
    lastWakeAt = now();
    if (current?.revision.data)
      lastRevision = `${current.revision.data.date}|${current.revision.data.revision}`;
    pending.add("revision");
    pending.add("overview");
    queueDetails();
    flush();
  };
  return {
    update(next: MonitorRefreshOptions) {
      const previous = current;
      current = next;
      const nextContext = `${next.view}|${next.day}|${next.coreDate}`;
      if (nextContext !== context) {
        for (const key of ["events", "boards", "core"] as const)
          pending.delete(key);
        context = nextContext;
      }
      if (!available()) return;
      if (previous && !previous.active && next.active) wake();
      const version = next.revision.data;
      if (version && next.overviewRevision && !next.revision.loading) {
        const key = `${version.date}|${version.revision}`;
        if (key !== lastRevision) {
          const changed =
            !!lastRevision ||
            version.date !== next.day ||
            version.revision !== next.overviewRevision;
          lastRevision = key;
          if (changed) {
            pending.add("overview");
            queueDetails();
          }
        }
      }
      flush();
    },
    tick() {
      if (!available()) return;
      pending.add("revision");
      if (now() - detailCheckedAt >= DETAIL_RECHECK_MS) {
        queueDetails();
        if (current?.overview.error) pending.add("overview");
      }
      // Current topic and pool edits need not change the capture receipt.
      if (now() - overviewCheckedAt >= OVERVIEW_RECHECK_MS)
        pending.add("overview");
      flush();
    },
    wake,
    suspend() {
      pending.clear();
      issuedAt.clear();
      lastWakeAt = -Infinity;
    },
  };
}

export function useMonitorRefresh(options: MonitorRefreshOptions) {
  const controller = useRef<ReturnType<
    typeof createMonitorRefreshController
  > | null>(null);
  if (!controller.current)
    controller.current = createMonitorRefreshController(
      () => performance.now(),
      () => document.visibilityState === "visible",
    );
  const refresh = controller.current;
  const hasConnected = useRef(false);
  useEffect(() => {
    refresh.update(options);
  }, [refresh, options]);
  useEffect(() => {
    if (!options.active) return;
    // Retained Activity pages disconnect effects while hidden; reconnecting
    // must recheck even when their last rendered active value was still true.
    if (hasConnected.current) refresh.wake();
    hasConnected.current = true;
    const timer = window.setInterval(
      () => refresh.tick(),
      MONITOR_REVISION_POLL_MS,
    );
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh.wake();
      else refresh.suspend();
    };
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
      refresh.suspend();
    };
  }, [options.active, refresh]);
}
