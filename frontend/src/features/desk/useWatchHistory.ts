import { useEffect, useMemo, useState } from "react";
import { api, useApi, usePageActive, type Row } from "../../lib/api";
import { mergeWatchHistory, watchHistoryBatches } from "./watchData";

export function useWatchHistory(
  day: string,
  snapshot: string | undefined,
  rows: readonly Row[],
) {
  const active = usePageActive();
  const ids = snapshot
    ? rows
        .map((r) => r.instrument_id)
        .sort()
        .join(",")
    : "";
  const pages = useMemo(
    () => (ids ? watchHistoryBatches(day, ids.split(",")) : []),
    [ids, day, snapshot],
  );
  const {
    data: first,
    error,
    loading,
    reload,
  } = useApi<Row>(pages[0]?.path ?? null, [snapshot]);
  const [batch, setBatch] = useState<{
    first: Row;
    pages: typeof pages;
    data: Row | null;
    error: string;
  }>();
  const current =
    batch && batch.pages === pages && batch.first === first ? batch : undefined;
  useEffect(() => {
    if (
      !snapshot ||
      !first ||
      !active ||
      !pages.length ||
      loading ||
      error ||
      current
    )
      return;
    const controller = new AbortController(),
      { signal } = controller;
    mergeWatchHistory(day, snapshot, pages, first, (path) =>
      api<Row>(path, { signal }),
    ).then(
      (data) => {
        if (!signal.aborted) setBatch({ first, pages, data, error: "" });
      },
      (cause) => {
        if (!signal.aborted)
          setBatch({
            first,
            pages,
            data: null,
            error: cause.message || "读取历史失败",
          });
      },
    );
    return () => controller.abort();
  }, [active, pages, first, snapshot, day, loading, error, current]);
  const issue =
    error ||
    current?.error ||
    (!pages.length && rows.length ? "缺少可核验的行情版本或股票代码。" : "");
  return {
    data: issue ? null : (current?.data ?? null),
    error: issue,
    loading: !!pages.length && !issue && !current,
    reload: () => {
      setBatch(undefined);
      reload();
    },
  };
}
