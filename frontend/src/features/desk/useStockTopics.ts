import { isCalendarDate } from "../../components/marketDate";
import { useEffect, useMemo, useState } from "react";
import { api, useApi, usePageActive, type Row } from "../../lib/api";
import { relatedTopics, relationshipSample } from "./relatedTopics";
import { indexNames } from "./deskData";

// Intraday, noon and auction records have frozen classifications and don't
// use this endpoint. Sort a stable, de-duplicated set, independent of row order.
function stockSymbols(ids: readonly unknown[]) {
  return [
    ...new Set(
      ids.filter(
        (v): v is string =>
          typeof v === "string" &&
          /^\d{6}\.(SH|SZ|BJ)$/.test(v) &&
          !(v in indexNames),
      ),
    ),
  ].sort();
}
export function stockTopicPage(
  day: string | undefined,
  ids: readonly unknown[],
) {
  if (!day || !isCalendarDate(day)) return null;
  const symbols = stockSymbols(ids);
  if (!symbols.length || symbols.length > 100) return null;
  return {
    day,
    symbols,
    path:
      "/market/desk/stock-topics?" +
      new URLSearchParams({ date: day, symbols: symbols.join(",") }),
  };
}

export function bindStockTopics(
  data: Row | null,
  page: ReturnType<typeof stockTopicPage>,
  snapshot?: string,
) {
  if (
    !data ||
    !page ||
    data.version !== "stock-topic-page-v1" ||
    data.date !== page.day ||
    !data.snapshot_id ||
    (snapshot && data.snapshot_id !== snapshot) ||
    !Array.isArray(data.items) ||
    data.items.length !== page.symbols.length ||
    !["dated_partial", "current_business_partial"].includes(data.state) ||
    data.membership_day !== page.day ||
    !data.membership_snapshot_id
  )
    return null;
  const byId = new Map<string, Row>();
  for (const row of data.items) {
    if (
      !row ||
      !page.symbols.includes(row.instrument_id) ||
      byId.has(row.instrument_id) ||
      row.topics_observed_date !== page.day ||
      !Array.isArray(row.topics) ||
      !Array.isArray(row.industries)
    )
      return null;
    if (
      data.state === "dated_partial" &&
      row.topics.some(
        (r: Row) => r?.kind === "manual" || r?.origin === "manual",
      )
    )
      return null;
    byId.set(row.instrument_id, row);
  }
  return byId;
}
export function useStockTopics(
  day: string | undefined,
  ids: readonly unknown[],
  snapshot?: string,
) {
  const page = stockTopicPage(day, ids);
  const result = useApi<Row>(page?.path ?? null);
  const data = bindStockTopics(result.data, page, snapshot);
  return {
    data,
    loading: !!page && result.loading,
    error: result.error,
    reload: result.reload,
  };
}

export function stockTopicSortKey(row: Row | undefined | null, day: string) {
  const tags = relatedTopics(row, day, "dated");
  return (
    relationshipSample(tags, tags.length)
      .map((t) => t.name)
      .join(" · ") || null
  );
}

export function stockTopicBatches(day: string | undefined, symbols: string) {
  if (!symbols || !day || !isCalendarDate(day)) return [];
  const ids = symbols.split(",");
  const pages: NonNullable<ReturnType<typeof stockTopicPage>>[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const page = stockTopicPage(day, ids.slice(i, i + 100));
    if (page) pages.push(page);
  }
  return pages;
}

const changed = "行情或行业归属已更新，请重新读取后再排序。";
export async function mergeStockTopicPages(
  pages: ReturnType<typeof stockTopicBatches>,
  first: Row,
  snapshot: string | undefined,
  read: (path: string) => Promise<Row>,
) {
  const rows = bindStockTopics(first, pages[0], snapshot);
  if (!rows) throw new Error(changed);
  for (const page of pages.slice(1)) {
    const next = await read(page.path);
    const part = bindStockTopics(next, page, first.snapshot_id);
    if (
      !part ||
      first.membership_snapshot_id !== next.membership_snapshot_id ||
      first.state !== next.state
    )
      throw new Error(changed);
    part.forEach((row, id) => rows.set(id, row));
  }
  return rows;
}

// 只有请求整份名单时才分批读取。保留 useApi 的首批失效、刷新和页面可见性处理。
// 排序前必须收齐同一观察日、同一行情与归属快照，各批次不单独发布。
export function useAllStockTopics(
  day: string | undefined,
  ids: readonly unknown[],
  snapshot?: string,
) {
  const key = day ? stockSymbols(ids).join(",") : "";
  const pages = useMemo(() => stockTopicBatches(day, key), [day, key]);
  const active = usePageActive();
  const {
    data: first,
    loading,
    error,
    reload,
  } = useApi<Row>(pages[0]?.path ?? null, [snapshot]);
  const [all, setAll] = useState<{
    pages: typeof pages;
    first: Row;
    data: Map<string, Row> | null;
    error: string;
  }>();
  const bound = useMemo(
    () => bindStockTopics(first, pages[0], snapshot),
    [first, pages, snapshot],
  );
  const invalid = !!first && !bound && first.state !== "unavailable";
  const loaded = all?.pages === pages && all.first === first ? all : undefined;
  const remaining = !!first && !!bound && pages.length > 1 && !loaded;
  useEffect(() => {
    if (!active || loading || error || !remaining || !first) return;
    const controller = new AbortController();
    const { signal } = controller;
    mergeStockTopicPages(pages, first, snapshot, (path) =>
      api<Row>(path, { signal }),
    ).then(
      (data) => {
        if (!signal.aborted) setAll({ pages, first, data, error: "" });
      },
      (cause) => {
        if (!signal.aborted)
          setAll({ pages, first, data: null, error: cause.message || changed });
      },
    );
    return () => controller.abort();
  }, [active, remaining, pages, first, snapshot, loading, error]);
  return {
    data:
      !bound || error
        ? null
        : pages.length > 1
          ? (loaded?.data ?? null)
          : bound,
    loading: !!pages.length && active && (loading || (remaining && !error)),
    error: !pages.length
      ? ""
      : error || (invalid ? changed : loaded?.error || ""),
    reload,
  };
}
