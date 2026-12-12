import { type Row } from "../../lib/api";
import { isCalendarDate } from "../../components/marketDate";
import {
  watchlistEventBaseline,
  watchlistPerformance,
} from "../watchlist/watchlistPresentation";
import { finite } from "./deskData";

export function watchHistory(day: string, ids: string[]) {
  if (
    !isCalendarDate(day) ||
    !ids.length ||
    ids.length > 32 ||
    !ids.every((id) => /^\d{6}\.(SH|SZ|BJ)$/.test(id))
  )
    return null;
  return (
    "/market/intraday/history?" +
    new URLSearchParams({
      date: day,
      slot: "close",
      symbols: [...new Set(ids)].sort().join(","),
    })
  );
}
export function watchHistoryBatches(day: string, ids: string[]) {
  const symbols = [...new Set(ids)].sort();
  const pages = [];
  for (let i = 0; i < symbols.length; i += 32) {
    const group = symbols.slice(i, i + 32),
      path = watchHistory(day, group);
    if (!path) return [];
    pages.push({ path, ids: group });
  }
  return pages;
}
export function sameWatchHistory(
  data: Row | null,
  day: string,
  snapshot: unknown,
) {
  return (
    !!snapshot &&
    data?.slot === "close" &&
    data.date === day &&
    data.as_of === day &&
    data.closing_date === day &&
    data.closing_snapshot_id === snapshot &&
    !!data.items &&
    typeof data.items === "object" &&
    !Array.isArray(data.items)
  );
}
export function watchHistoryAt(
  data: Row | null,
  day: string,
  snapshot: unknown,
  id: string,
) {
  if (!sameWatchHistory(data, day, snapshot)) return null;
  const item = data?.items[id];
  return item?.history_as_of === day && item.closing_snapshot_id === snapshot
    ? item
    : null;
}
/** Read historical returns only when needed. Publish a complete generation
 * together. A missing stock can be unknown, a foreign snapshot cannot rank. */
export async function mergeWatchHistory(
  day: string,
  snapshot: string,
  pages: ReturnType<typeof watchHistoryBatches>,
  first: Row,
  read: (path: string) => Promise<Row>,
) {
  const items: Record<string, Row> = {};
  for (const [i, page] of pages.entries()) {
    const data = i === 0 ? first : await read(page.path);
    if (!sameWatchHistory(data, day, snapshot))
      throw new Error("自选行情日期或版本已变化，请刷新名单。");
    for (const id of page.ids) {
      const row = watchHistoryAt(data, day, snapshot, id);
      if (row) items[id] = row;
      else if (
        data.items[id]?.history_as_of ||
        (data.items[id]?.closing_snapshot_id &&
          data.items[id].closing_snapshot_id !== snapshot)
      )
        throw new Error("自选成员历史与当前行情不匹配，请刷新名单。");
    }
  }
  return { ...first, items };
}
export function watchRows(rows: Row[], day: string): Row[] {
  return rows.map((r) => ({
    ...r,
    performance: watchlistPerformance(r),
    eventBaseline: watchlistEventBaseline(r),
    quote:
      r.quote_date === day && finite(r.latest_price) && r.latest_price > 0
        ? r.latest_price
        : null,
    daily:
      r.quote_date === day && finite(r.today_change_pct)
        ? r.today_change_pct
        : null,
    gain: watchlistPerformance(r).value,
  }));
}
