import { useEffect, useEffectEvent } from "react";
import { useToast } from "../../components/UI";
import { api } from "../../lib/api";
import { savedToastPreference } from "../watchlist/useBellNotifications";

type Notice = {
  id: string;
  name: string;
  source_at_ms: number;
  published_at_ms: number;
};
type Feed = { date: string; checked_at_ms: number; items: Notice[] };

const POLL_MS = 15_000;
const STORAGE = "workbench-mainline-notices";

function unseen(day: string, items: Notice[]) {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE) || "null");
    const ids = new Set<string>(stored?.day === day ? stored.ids : []);
    const next = items.filter((item) => !ids.has(item.id));
    if (next.length)
      localStorage.setItem(
        STORAGE,
        JSON.stringify({ day, ids: [...ids, ...next.map(({ id }) => id)] }),
      );
    return next;
  } catch {
    return items;
  }
}

export function useMainlineNotices(
  day: string,
  live: boolean,
  refresh: () => void,
) {
  const toast = useToast();
  const show = useEffectEvent((items: Notice[]) => {
    refresh();
    const names = items.map(({ name }) => name);
    const preview = names.slice(0, 3).join("、");
    toast(
      `跨日重复活跃 · ${preview}${names.length > 3 ? ` 等 ${names.length} 个方向` : ""}。请在「盘中观察 → 主线发现与跟踪」查看原档。`,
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
    async function poll(signal: AbortSignal, baseline = 0, previous = 0) {
      try {
        const feed = await api<Feed>(
          `/market/intraday/mainline/activity-notices?date=${encodeURIComponent(day)}`,
          { signal },
        );
        if (signal.aborted) return;
        if (feed.date !== day || !Number.isFinite(feed.checked_at_ms)) {
          baseline = previous = 0;
          return;
        }
        const checked = feed.checked_at_ms;
        if (!baseline || checked < previous || checked - previous > POLL_MS * 3)
          baseline = checked;
        const fresh = feed.items.filter(
          (item) =>
            item.source_at_ms > baseline && item.published_at_ms > previous,
        );
        previous = checked;
        if (fresh.length) {
          const deliver = () => {
            if (
              signal.aborted ||
              document.visibilityState !== "visible" ||
              !savedToastPreference()
            )
              return;
            const next = unseen(day, fresh);
            if (next.length) show(next);
          };
          if (navigator.locks) await navigator.locks.request(STORAGE, deliver);
          else deliver();
        }
      } catch {
        // The first successful read after an interruption becomes a baseline.
        baseline = previous = 0;
      } finally {
        if (!signal.aborted)
          timer = window.setTimeout(
            () => poll(signal, baseline, previous),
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
