import { isCalendarDate } from "../../components/marketDate";
import {
  createStockNavigation,
  stockNavigationPosition,
  stockSelectionForOpen,
} from "../../components/stockNavigation";
import type {
  StockNavigation,
  StockSelection,
} from "../../components/stockNavigation";
import type { CoreObservationView } from "./coreObservationApi";
import { coreResearchBackground } from "./coreObservationPresentation";

const day = (value: unknown): string | null =>
  typeof value === "string" && isCalendarDate(value) ? value : null;
type ClockRead = {
  data: { today?: unknown; default_date?: unknown } | null;
  loading: boolean;
  error: string;
};
export function coreServerDay(
  clockDate: unknown,
  observedDate: unknown,
): string {
  return (
    [day(clockDate), day(observedDate)]
      .filter((value): value is string => value !== null)
      .sort()
      .at(-1) || ""
  );
}
export function coreWorkspaceDate(
  requested: string,
  clock: ClockRead,
): {
  state: "ready" | "loading" | "error";
  date: string;
  defaultDate: string;
  reason: string;
} {
  const today = day(clock.data?.today);
  const retained = day(clock.data?.default_date);
  const defaultDate =
    today && retained && retained <= today ? retained : today || "";
  const date = day(requested) || defaultDate;
  if (date) return { state: "ready", date, defaultDate, reason: "" };
  if (clock.error)
    return { state: "error", date, defaultDate, reason: clock.error };
  if (clock.loading || !clock.data)
    return { state: "loading", date, defaultDate, reason: "" };
  return {
    state: "error",
    date,
    defaultDate,
    reason: "服务尚未返回有效的上海今日日期，请重新读取。",
  };
}

function cutoff(
  selected: string,
  today: unknown,
  published: readonly string[],
): string | null {
  const selectedDay = day(selected),
    current = day(today);
  if (!selectedDay) return null;
  const latest = published
    .filter((value) => day(value))
    .sort()
    .at(-1);
  const bound = current || latest;
  return bound ? (selectedDay < bound ? selectedDay : bound) : null;
}
export function corePublishedChartDate(
  selected: string,
  today: unknown,
  published: readonly string[],
): string | null {
  const limit = cutoff(selected, today, published);
  return limit
    ? published
        .filter((value) => day(value) && value <= limit)
        .sort()
        .at(-1) || null
    : null;
}

/** A frozen daily/session basis can be newer than a stale bootstrap calendar. */
export function coreStockSelection(
  id: string,
  selected: string,
  today: unknown,
  published: readonly string[],
  navigation?: StockNavigation,
): StockSelection | null {
  const limit = cutoff(selected, today, published);
  const position = stockNavigationPosition(navigation, id);
  const navDate = position ? day(navigation?.asOf) : null;
  const trustedNavigation = !!(limit && navDate && navDate <= limit);
  const chartDate = trustedNavigation
    ? navDate
    : corePublishedChartDate(selected, today, published);
  if (!chartDate) return null;
  const bounded =
    trustedNavigation && position && navigation
      ? {
          ...navigation,
          asOf: chartDate,
          maxChartDate: chartDate,
          initialPriceBasis: "forward" as const,
        }
      : createStockNavigation([{ instrument_id: id }], {
          source: "market",
          scopeKey: `core-observation:search:${selected}`,
          label: "核心观察 · 全局搜索",
          asOf: chartDate,
          maxChartDate: chartDate,
          initialPriceBasis: "forward",
        });
  return stockSelectionForOpen(id, bounded, chartDate);
}

/** Missing core projection does not make today's unpublished close a chart basis. */
export function coreViewChartDate(
  view: CoreObservationView,
  selected: string,
  published: readonly string[],
): string | null {
  const today = day(view.today) || day(view.today_pool_date);
  const limit = cutoff(selected, today, published);
  if (!limit || view.date !== selected) return null;
  const kind = view.kind || view.snapshot?.kind;
  const sessionBasis = day(view.snapshot?.basis_date) || day(view.basis_date);
  if (
    view.snapshot &&
    kind === "session_plan" &&
    sessionBasis &&
    sessionBasis < selected &&
    sessionBasis <= limit
  )
    return sessionBasis;
  if (view.snapshot && kind === "daily_close" && selected <= limit)
    return selected;
  const background = coreResearchBackground(view, selected);
  if (background && background.basis_date <= limit)
    return background.basis_date;
  const basis = view.basis_snapshot;
  if (
    basis?.snapshot?.kind === "daily_close" &&
    day(basis.date) &&
    basis.date < selected &&
    basis.date <= limit
  )
    return basis.date;
  return corePublishedChartDate(selected, today, published);
}
