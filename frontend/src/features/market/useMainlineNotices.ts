import { useEffect, useEffectEvent } from "react";
import { useToast } from "../../components/UI";
import { api } from "../../lib/api";
import { savedToastPreference } from "../watchlist/useBellNotifications";

type Notice = {
  id: string;
  session: "am" | "pm";
  source_at_ms: number;
  published_at_ms: number;
  qualified_count: number;
  representatives: {
    name: string;
    first_count: number;
    latest_count: number;
  }[];
};
type Feed = { date: string; checked_at_ms: number; items: Notice[] };

const POLL_MS = 15_000;
const STORAGE = "workbench-mainline-notices";
const STORE = "half-days";

async function claim(day: string, item: Notice, eligible: () => boolean) {
  try {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(STORAGE, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      // A read/write transaction serializes claims from every same-origin tab.
      return await new Promise<boolean>((resolve) => {
        const transaction = db.transaction(STORE, "readwrite");
        const store = transaction.objectStore(STORE);
        const request = store.get(item.session);
        let claimed = false;
        request.onsuccess = () => {
          if ((request.result?.day ?? "") >= day || !eligible()) return;
          store.put({ day, id: item.id }, item.session);
          claimed = true;
        };
        transaction.oncomplete = () => resolve(claimed);
        transaction.onabort = () => resolve(false);
      });
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
}

export function useMainlineNotices(
  day: string,
  live: boolean,
  refresh: () => void,
) {
  const toast = useToast();
  const show = useEffectEvent((item: Notice) => {
    refresh();
    const preview = item.representatives
      .map(
        ({ name, first_count, latest_count }) =>
          `${name} ${first_count}→${latest_count} 只`,
      )
      .join("、");
    const remaining = item.qualified_count - item.representatives.length;
    toast(
      `${item.session === "am" ? "上午" : "下午"}首次复现 · ${preview}${remaining > 0 ? `等 ${item.qualified_count} 个方向` : ""}。主线跟踪可看两日原档。`,
    );
  });

  useEffect(() => {
    if (!live) return;
    let controller: AbortController | undefined;
    let timer: number | undefined;
    function stop() {
      window.clearTimeout(timer);
      controller?.abort();
      controller = undefined;
    }
    async function poll(
      signal: AbortSignal,
      baseline = 0,
      previous = 0,
      lastRead = 0,
    ) {
      const started = performance.now();
      try {
        const feed = await api<Feed>(
          `/market/intraday/mainline/activity-notices?date=${encodeURIComponent(day)}`,
          { signal },
        );
        if (signal.aborted) return;
        if (
          feed.date !== day ||
          !Number.isFinite(feed.checked_at_ms) ||
          !Array.isArray(feed.items)
        ) {
          baseline = previous = lastRead = 0;
          return;
        }
        const checked = feed.checked_at_ms;
        const received = performance.now();
        if (
          !baseline ||
          checked < previous ||
          checked - previous > POLL_MS * 3 ||
          received - lastRead > POLL_MS * 3 ||
          received - started > POLL_MS
        )
          baseline = checked;
        const fresh = feed.items.find(
          (item) =>
            (item.session === "am" || item.session === "pm") &&
            item.representatives?.length > 0 &&
            item.source_at_ms > baseline &&
            item.source_at_ms <= item.published_at_ms &&
            item.published_at_ms > previous &&
            item.published_at_ms <= checked,
        );
        previous = checked;
        lastRead = received;
        const eligible = () =>
          !signal.aborted &&
          document.visibilityState === "visible" &&
          navigator.onLine &&
          savedToastPreference();
        if (
          fresh &&
          eligible() &&
          (await claim(day, fresh, eligible)) &&
          eligible()
        )
          show(fresh);
      } catch {
        // The first successful read after an interruption becomes a baseline.
        baseline = previous = lastRead = 0;
      } finally {
        if (!signal.aborted)
          timer = window.setTimeout(
            () => poll(signal, baseline, previous, lastRead),
            POLL_MS,
          );
      }
    }
    function resume() {
      stop();
      if (document.visibilityState !== "visible" || !navigator.onLine) return;
      controller = new AbortController();
      void poll(controller.signal);
    }

    resume();
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("online", resume);
    window.addEventListener("offline", stop);
    return () => {
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", resume);
      window.removeEventListener("offline", stop);
      stop();
    };
  }, [day, live]);
}
