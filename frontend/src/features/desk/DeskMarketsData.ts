import { useEffect, useState } from "react";
import { api, list, usePageActive, type Row } from "../../lib/api";

// 板块和监管名单复用首份留档。超过 limit 的部分须在筛选、排序前读完，不能混合快照。
export async function completeMarketRows(
  path: string,
  first: Row,
  read: (path: string) => Promise<Row>,
) {
  const rows = [...list(first)];
  const pageSize = 200;
  const fail = "行情名单的日期、版本或数量已变化，请重新读取。";
  if (!first.snapshot_id || !rows.length || rows.length % pageSize)
    throw new Error(fail);
  const match = [
    "date",
    "snapshot_id",
    "total",
    "monitor_scope",
    "requested_date",
    "monitor_observed_date",
    "monitor_fetched_at",
    "quote_as_of",
    "review_revision",
  ];
  const memberSnapshot = first.membership_coverage?.source_snapshot_id;
  const memberDate = first.membership_coverage?.source_snapshot_day;
  while (rows.length < first.total) {
    const page = 1 + rows.length / pageSize;
    const next = await read(path + "&page_size=" + pageSize + "&page=" + page);
    if (
      match.some((k) => next[k] !== first[k]) ||
      memberSnapshot !== next.membership_coverage?.source_snapshot_id ||
      memberDate !== next.membership_coverage?.source_snapshot_day ||
      next.page !== page ||
      next.page_size !== pageSize ||
      list(next).length !== Math.min(pageSize, first.total - rows.length)
    )
      throw new Error(fail);
    rows.push(...list(next));
  }
  return { ...first, items: rows };
}

export function useCompleteMarketRows(
  path: string | null,
  result: {
    data: Row | null;
    loading: boolean;
    error: string;
    reload: () => void;
  },
) {
  const active = usePageActive();
  const first = result.data;
  const [extra, setExtra] = useState<{
    path: string;
    source: Row;
    data: Row | null;
    error: string;
  }>();
  const loaded =
    first && extra?.source === first && extra.path === path ? extra : undefined;
  const remaining =
    !!path &&
    !!first &&
    Number.isSafeInteger(first.total) &&
    first.total > list(first).length;
  useEffect(() => {
    if (
      !active ||
      !path ||
      !first ||
      result.loading ||
      result.error ||
      !remaining ||
      loaded
    )
      return;
    const controller = new AbortController();
    const { signal } = controller;
    completeMarketRows(path, first, (path) => api<Row>(path, { signal })).then(
      (data) => {
        if (!signal.aborted) setExtra({ path, source: first, data, error: "" });
      },
      (cause) => {
        if (!signal.aborted)
          setExtra({
            path,
            source: first,
            data: null,
            error: cause.message || "读取行情名单失败",
          });
      },
    );
    return () => controller.abort();
  }, [path, first, active, remaining, loaded, result.loading, result.error]);
  return {
    data: remaining ? (loaded?.data ?? null) : first,
    loading:
      result.loading || (active && remaining && !loaded && !result.error),
    error: result.error || loaded?.error || "",
    reload: result.reload,
  };
}
