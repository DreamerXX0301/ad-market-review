import { useCallback, useEffect, useRef, useState } from "react";
import { api, useApi, usePageActive } from "../../lib/api";
import {
  readTimeline,
  recoveryQuery,
  updateCount,
  type NewsMode,
  type NewsStatus,
  type SelectedBatch,
  type TimelinePage,
} from "./newsTimeline";

type State = {
  key: string;
  page: TimelinePage | null;
  pending: { page: TimelinePage; added: number } | null;
  loading: boolean;
  error: string;
};
const empty: State = {
  key: "",
  page: null,
  pending: null,
  loading: false,
  error: "",
};

export function useNewsTimeline(
  date: string,
  mode: NewsMode,
  late: boolean,
  selection: SelectedBatch | null,
  reloadBrief: () => void,
  reloadCalendar: () => void,
) {
  const active = usePageActive();
  const status = useApi<NewsStatus>("/market/news-events/status?date=" + date);
  const info = status.data?.date === date ? status.data : null;
  const [refresh, bump] = useState(0);
  const [state, set] = useState(empty);
  const live = info?.today === date;
  const revision = info?.content_revision;
  const previous = useRef<{ date: string; revision: string } | null>(null);
  const scope =
    mode === "brief" ||
    (mode === "overnight" && !info?.overnight) ||
    (mode === "recovery" && !info?.recovery)
      ? null
      : mode;
  const includeLate = late && !live && scope !== "recovery";
  const { batch, suffix } = recoveryQuery(
    scope === "recovery" ? (info?.recovery?.id ?? null) : null,
    selection,
  );
  const key = scope
    ? "/market/news-events/timeline?date=" +
      date +
      "&scope=" +
      scope +
      (includeLate ? "&include_late=true" : "") +
      suffix
    : "";

  const reload = useCallback(() => {
    status.reload();
    reloadBrief();
    reloadCalendar();
    bump((n) => n + 1);
  }, [status.reload, reloadBrief, reloadCalendar]);

  useEffect(() => {
    if (!active || !live) return;
    const poll = () => {
      if (!document.hidden) status.reload();
    };
    const timer = window.setInterval(poll, 30000);
    document.addEventListener("visibilitychange", poll);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [active, live, status.reload]);

  useEffect(() => {
    if (!revision || !active) return;
    if (
      previous.current?.date === date &&
      previous.current.revision !== revision
    ) {
      reloadBrief();
      reloadCalendar();
    }
    previous.current = { date, revision };
  }, [revision, date, active, reloadBrief, reloadCalendar]);

  useEffect(() => {
    if (!active || !scope || !key || !revision) return;
    const abort = new AbortController();
    set((s) => ({
      ...(s.key === key ? s : empty),
      key,
      loading: true,
      error: "",
    }));
    readTimeline(key, date, scope, (path) =>
      api<TimelinePage>(path, { signal: abort.signal, cache: "no-store" }),
    )
      .then((page) => {
        if (abort.signal.aborted) return;
        set((s) => {
          const added =
            live && s.key === key && s.page ? updateCount(s.page, page) : null;
          if (added !== null)
            return {
              ...s,
              pending: { page, added },
              loading: false,
              error: "",
            };
          return { ...empty, key, page };
        });
      })
      .catch((error) => {
        if (!abort.signal.aborted) {
          if (error.status === 409 && scope === "recovery") status.reload();
          set((s) => ({
            ...s,
            loading: false,
            error: error.message || "快讯读取失败",
          }));
        }
      });
    return () => abort.abort();
  }, [active, scope, date, key, live, revision, refresh, status.reload]);

  const accept = () =>
    set((s) => (s.pending ? { ...s, page: s.pending.page, pending: null } : s));
  const current = state.key === key ? state : empty;
  return {
    ...current,
    key,
    info,
    status,
    reload,
    accept,
    includeLate,
    live,
    batch,
  };
}
