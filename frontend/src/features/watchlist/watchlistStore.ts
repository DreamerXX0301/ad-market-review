import { useEffect, useSyncExternalStore } from "react";
import { api, post } from "../../lib/api";
import { LINE_ALERT_CHECK_FINISHED } from "../../lib/workbenchEvents";

export const WATCHLIST_CHANGED = "workbench-watchlist-changed";
export type WatchlistSource = {
  trackingRoundId?: string;
  sourceKind?: "stock" | "tracking" | "sector" | "topic";
  sourceId?: string;
  sourceName?: string;
  observedDate?: string;
};
type MembershipState = {
  ids: ReadonlySet<string>;
  loaded: boolean;
  loading: boolean;
  error: string;
};
let state: MembershipState = {
  ids: new Set(),
  loaded: false,
  loading: false,
  error: "",
};
const listeners = new Set<() => void>();
let inflight: Promise<void> | null = null;
let readCrossedGap = false;
let revision = 0;
let refreshingCompletion = false;
let completionAgain = false;
async function refreshAfterLineCheck() {
  completionAgain = true;
  if (refreshingCompletion) return;
  refreshingCompletion = true;
  try {
    while (completionAgain) {
      // A pre-completion request may still return the earlier ID list. Read
      // again after it settles instead of treating that response as fresh.
      if (inflight) await inflight;
      completionAgain = false;
      const started = revision;
      await refreshWatchlistMembership();
      if (revision !== started) completionAgain = true;
    }
  } finally {
    refreshingCompletion = false;
    window.dispatchEvent(new Event(WATCHLIST_CHANGED));
  }
}
const skipSubscription = () => () => {};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  if (listeners.size === 1) {
    window.addEventListener(LINE_ALERT_CHECK_FINISHED, refreshAfterLineCheck);
    // Changes can happen while no stock detail or star button is mounted.
    if (state.loaded) void refreshWatchlistMembership();
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      window.removeEventListener(
        LINE_ALERT_CHECK_FINISHED,
        refreshAfterLineCheck,
      );
      // Ignore React's synchronous unsubscribe/resubscribe cycle. A real gap
      // can miss changes, so a read started before it cannot settle a remount.
      const pending = inflight;
      if (pending)
        queueMicrotask(() => {
          if (!listeners.size && inflight === pending) readCrossedGap = true;
        });
    }
  };
};
const snapshot = () => state;
function publish(next: MembershipState) {
  state = next;
  listeners.forEach((listener) => listener());
}
export function refreshWatchlistMembership(): Promise<void> {
  if (inflight) return inflight;
  const started = revision;
  const current = () => revision === started && !readCrossedGap;
  publish({ ...state, loading: true, error: "" });
  inflight = api<{ instrument_ids: string[] }>("/watchlist/ids")
    .then((data) => {
      if (current())
        publish({
          ids: new Set(data.instrument_ids),
          loaded: true,
          loading: false,
          error: "",
        });
    })
    .catch((error: Error) => {
      if (current())
        publish({ ...state, loading: false, error: error.message });
    })
    .finally(() => {
      inflight = null;
      // A pending line check already schedules its own post-completion read.
      const resume = readCrossedGap && listeners.size > 0 && !completionAgain;
      readCrossedGap = false;
      if (resume) return refreshWatchlistMembership();
      if (state.loading) publish({ ...state, loading: false });
    });
  return inflight;
}
function changed(instrumentId: string, selected: boolean) {
  revision += 1;
  const ids = new Set(state.ids);
  if (selected) ids.add(instrumentId);
  else ids.delete(instrumentId);
  publish({ ...state, ids, error: "" });
  window.dispatchEvent(new Event(WATCHLIST_CHANGED));
}
export async function addWatchlistItem(
  instrumentId: string,
  source: WatchlistSource = {},
) {
  const result = await post("/watchlist", {
    instrument_id: instrumentId,
    tracking_round_id: source.trackingRoundId,
    source_kind: source.sourceKind,
    source_id: source.sourceId,
    source_name: source.sourceName,
    observed_date: source.observedDate,
  });
  changed(instrumentId, true);
  return result;
}
export async function removeWatchlistItem(instrumentId: string) {
  await api("/watchlist/" + encodeURIComponent(instrumentId), {
    method: "DELETE",
  });
  changed(instrumentId, false);
}
export function useWatchlistMembership(enabled = true) {
  const value = useSyncExternalStore(
    enabled ? subscribe : skipSubscription,
    snapshot,
  );
  useEffect(() => {
    if (enabled && !state.loading && (!state.loaded || state.error))
      void refreshWatchlistMembership();
  }, [enabled]);
  return value;
}
