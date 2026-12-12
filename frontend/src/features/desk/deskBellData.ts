import { isCalendarDate } from "../../components/marketDate";
import type { Row } from "../../lib/api";
import { makeFuzzyMatcher } from "../../lib/fuzzySearch";
import { groupMonitorEvents } from "../monitor/monitorEventGrouping";
import { monitorType } from "../monitor/monitorTypes";
import type {
  BellSummary,
  DailySummary,
  Opportunity,
  Stock,
} from "../watchlist/LineAlertNotice";
import {
  lineAlertSource,
  lineAlertView,
} from "../watchlist/lineAlertPresentation";

type Archive = NonNullable<BellSummary["monitor_archive"]>;
export type BellScope =
  | { kind: "archive"; date: string; archive: Archive }
  | { kind: "live"; date: string; summary: BellSummary }
  | { kind: "daily"; date: string; daily: DailySummary };

export type BellRecord = {
  label: string;
  source: string;
  at?: number;
  state?: string;
  event?: Row;
  signal?: Opportunity["signals"][number];
};
export type BellStock = Stock & {
  count?: number;
  records: BellRecord[];
  unread?: boolean;
  opportunity?: Opportunity;
};
export type BellFilters = {
  query: string;
  condition: string;
  state: string;
  read: string;
};
export const initialFilters: BellFilters = {
  query: "",
  condition: "",
  state: "",
  read: "",
};
export const dailyLimit = 1000;

const count = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function validStocks(rows: Stock[], total: number) {
  return (
    count(total) &&
    Array.isArray(rows) &&
    rows.length <= total &&
    rows.every(
      (r) => typeof r?.instrument_id === "string" && r.instrument_id.trim(),
    ) &&
    new Set(rows.map((r) => r.instrument_id)).size === rows.length
  );
}

const time = new Intl.DateTimeFormat("zh-CN", {
  hourCycle: "h23",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  timeZone: "Asia/Shanghai",
});
const calendar = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai",
});

/** An after-close check may be recorded on a different day. Never give that
 * timestamp the meaning of a trade or a same-day intraday sample. */
export function bellTime(at: unknown, day: string, saved = false) {
  if (
    typeof at !== "number" ||
    !Number.isSafeInteger(at) ||
    at <= 0 ||
    !Number.isFinite(new Date(at).valueOf())
  )
    return "时间待核";
  const actual = calendar.format(at);
  if (actual === day) return time.format(at);
  return saved && actual > day ? actual + " " + time.format(at) : "时间待核";
}

export function bellScope(
  tab: "intraday" | "daily",
  summary: BellSummary | null,
  daily: DailySummary | null,
): BellScope | null {
  if (tab === "daily") {
    const date = daily?.business_date;
    return daily &&
      date &&
      isCalendarDate(date) &&
      count(daily.total) &&
      validStocks(daily.stock_items, daily.stock_total) &&
      daily.stock_total <= daily.total &&
      daily.stock_items.every(
        (s) =>
          Array.isArray(s.rules) &&
          s.rules.every((rule) => rule && typeof rule === "object"),
      ) &&
      (!summary || date <= summary.date)
      ? { kind: "daily", date, daily }
      : null;
  }
  if (!summary || !isCalendarDate(summary.date)) return null;
  const archive = summary.monitor_archive;
  if (!archive) {
    const total = summary.record_stock_total ?? summary.stock_total;
    if (
      !validStocks(summary.stock_items, total) ||
      !count(summary.stock_total) ||
      summary.stock_total > total ||
      !summary.stock_items.every(
        (s) =>
          Array.isArray(s.signals) &&
          s.signals.every(
            (signal) =>
              typeof signal?.label === "string" &&
              ["intraday_monitor", "core_observation"].includes(signal.source),
          ),
      )
    )
      return null;
    return { kind: "live", date: summary.date, summary };
  }
  return isCalendarDate(archive.date) &&
    archive.date < summary.date &&
    validStocks(archive.stocks, archive.stock_count) &&
    count(archive.event_count) &&
    archive.event_count >= archive.stock_count &&
    archive.stocks.every(
      (s) =>
        Array.isArray(s.types) &&
        s.types.every((label) => typeof label === "string") &&
        count(s.event_count),
    )
    ? { kind: "archive", date: archive.date, archive }
    : null;
}

export function bellPath(scope: BellScope) {
  if (scope.kind === "daily") {
    const limit = Math.max(1, Math.min(scope.daily.total, dailyLimit));
    return `/watchlist/line-alerts?scope=today&as_of=${scope.date}&limit=${limit}`;
  }
  if (scope.kind === "live") {
    const { stock_items, observed_stock_ids, record_stock_total } =
      scope.summary;
    if (
      !observed_stock_ids ||
      observed_stock_ids.length !== record_stock_total ||
      observed_stock_ids.length <= stock_items.length
    )
      return null;
  }
  return `/intraday-monitor/events?date=${scope.date}&scope=day`;
}

/** A routine poll of the small bell summary must not repeatedly fetch the
 * entire day. Recheck only when the selected batch, members or receipts change. */
export function liveRevision(summary: BellSummary) {
  return JSON.stringify([
    summary.monitor_batch,
    summary.observed_stock_ids,
    summary.stock_total,
    summary.record_unread_stock_count,
    summary.unread_stock_ids,
    summary.stock_items.map((stock) =>
      stock.signals.map((s) => [
        s.event_id,
        s.at_ms,
        s.signal_status,
        s.unread,
      ]),
    ),
  ]);
}

export function bellState(state: string | undefined, historical: boolean) {
  switch (state) {
    case "active":
      return historical ? "当日保持" : "当前确认";
    case "faded":
      return "已回落";
    case "pending":
      return "待核验";
    case "weak":
      return "走弱";
    case "quiet":
      return "观察";
    case "triggered":
      return "已触发";
    case "invalidated":
      return "失守风险";
    default:
      return "状态待核";
  }
}

function dailySource(row: Row) {
  return ["manual_line", "automatic_price_volume"].includes(row.source_kind)
    ? lineAlertSource(row)
    : "来源待核";
}

/** Unknown evaluations can include catch-up days and repeated rules. They are
 * not alert events and never participate in the stock list or chart order. */
export function checkGaps(data: Row, day: string, source: string) {
  const groups = new Map<string, number>();
  if (
    data.business_date !== day ||
    data.as_of !== day ||
    !Array.isArray(data.unknowns)
  )
    return groups;
  for (const row of data.unknowns) {
    if (row?.trade_date !== day || row.source_kind !== source) continue;
    const label =
      (row.instrument_id || "证券待核") + " · " + (row.reason || "依据待核验");
    groups.set(label, (groups.get(label) ?? 0) + 1);
  }
  return groups;
}

export function hasReceipts(stock: Opportunity) {
  return (
    Object.keys(stock.ack_tokens?.monitor_events ?? {}).length > 0 ||
    !!stock.ack_tokens?.core_event_ids?.length
  );
}

export function bellPreview(scope: BellScope): BellStock[] {
  if (scope.kind === "archive") {
    return scope.archive.stocks.map((stock) => ({
      ...stock,
      count: stock.event_count,
      records: stock.types.map((label) => ({ label, source: "盘中监控" })),
    }));
  }
  if (scope.kind === "daily") {
    return scope.daily.stock_items.map((stock) => ({
      ...stock,
      // The summary deduplicates rules. It cannot give us event times by rule.
      count: count((stock as Row).event_count)
        ? (stock as Row).event_count
        : undefined,
      records: stock.rules.map((rule) => ({
        label: rule.title || lineAlertView(rule).title,
        source: dailySource(rule),
      })),
    }));
  }
  return scope.summary.stock_items.map((stock) => ({
    ...stock,
    opportunity: stock,
    count: stock.signals.length,
    // stock.unread only counts still-active signals in the current contract.
    unread:
      hasReceipts(stock) || stock.signals.some((s) => s.unread === true)
        ? true
        : stock.unread,
    records: stock.signals.map((signal) => ({
      label: signal.label,
      source: signal.source === "core_observation" ? "核心观察" : "盘中监控",
      state: signal.signal_status,
      at: signal.at_ms,
      signal,
    })),
  }));
}

function validEvents(data: Row, date: string): data is Row & { items: Row[] } {
  if (!Array.isArray(data.items)) return false;
  const ids = new Set<string>();
  for (const event of data.items) {
    if (
      event?.trade_date !== date ||
      typeof event.event_id !== "string" ||
      !event.event_id ||
      ids.has(event.event_id) ||
      typeof event.instrument_id !== "string" ||
      !event.instrument_id.trim() ||
      (event.code && event.code !== event.instrument_id.split(".")[0])
    )
      return false;
    ids.add(event.event_id);
  }
  return true;
}

function dailyStocks(items: Row[]): BellStock[] {
  const stocks = new Map<string, BellStock>();
  for (const event of items) {
    const { instrument_id, code, name } = event;
    let stock = stocks.get(instrument_id);
    if (!stock) {
      stock = { instrument_id, code, name, records: [] };
      stocks.set(instrument_id, stock);
    }
    stock.records.push({
      label: event.title || lineAlertView(event).title,
      source: dailySource(event),
      at: event.created_at_ms,
      state: event.state,
      event,
    });
    stock.count = stock.records.length;
  }
  return [...stocks.values()];
}

function monitorStocks(items: Row[]): BellStock[] {
  return groupMonitorEvents(items).map(
    ({ instrument_id, name, code, events }) => ({
      instrument_id,
      name,
      code,
      count: events.length,
      records: events.map((event) => ({
        label: monitorType("event", event.type).label,
        source: "盘中监控",
        at: event.first_seen_at_ms,
        state: event.signal_status,
        event,
      })),
    }),
  );
}

/** Read the server's frozen confirmations only. The monitor also contains
 * other events and supplies no bell acknowledgement tokens for extra rows. */
function otherConfirmations(
  summary: BellSummary,
  items: Row[],
  preview: BellStock[],
) {
  const ids = summary.observed_stock_ids;
  if (!ids || new Set(ids).size !== summary.record_stock_total) return null;
  const rows = monitorStocks(
    items.filter(
      (item) =>
        ["pressure_breakout", "breakout_pullback"].includes(item.type) &&
        Array.isArray(item.sources) &&
        item.sources.some(
          (s: Row) =>
            s?.evidence?.confirmation === "confirmed" &&
            ["intraday-monitor-rules-v4", "intraday-monitor-rules-v5"].includes(
              s.evidence.rules_version,
            ),
        ),
    ),
  );
  if (
    rows.some((r) =>
      r.records.some(
        ({ event }) =>
          typeof event?.unread !== "boolean" ||
          !["active", "faded", "pending"].includes(event.signal_status),
      ),
    )
  )
    return null;
  const byId = new Map(rows.map((r) => [r.instrument_id, r]));
  if (rows.length !== ids.length || ids.some((id) => !byId.has(id)))
    return null;
  for (const row of preview) {
    const full = byId.get(row.instrument_id);
    if (
      full?.count !== row.count ||
      !row.records.every(({ signal }) =>
        full?.records.some(
          ({ event }) =>
            event?.event_id === signal?.event_id &&
            event?.last_seen_at_ms === signal?.at_ms &&
            event?.unread === signal?.unread &&
            event?.signal_status === signal?.signal_status,
        ),
      )
    )
      return null;
    byId.set(row.instrument_id, row);
  }
  const all = ids.map((id) => {
    const stock = byId.get(id)!;
    if (stock.opportunity) return stock;
    return {
      ...stock,
      unread: stock.records.some((r) => r.event?.unread === true),
      records: stock.records.map((r) => ({
        ...r,
        at: r.event?.last_seen_at_ms,
      })),
    };
  });
  return all.filter((r) => r.unread).length ===
    summary.record_unread_stock_count &&
    all.filter((r) => r.records.some((s) => s.state === "active")).length ===
      summary.stock_total
    ? all
    : null;
}

/** Reject the whole join if a read is partial, stale, filtered or cross-day. */
export function bellDetails(
  scope: BellScope,
  data: Row | null,
  preview: BellStock[],
) {
  if (!data || !validEvents(data, scope.date)) return null;
  if (scope.kind === "daily") {
    const { daily, date } = scope;
    if (
      data.business_date !== date ||
      data.as_of !== date ||
      data.scope !== "today" ||
      data.total !== daily.total ||
      data.today_total !== daily.total ||
      data.items.length !== Math.min(data.total, dailyLimit) ||
      // The shared evidence view assumes a known source and final event state.
      data.items.some(
        (event) =>
          !["manual_line", "automatic_price_volume"].includes(
            event.source_kind,
          ) || !["triggered", "invalidated"].includes(event.state),
      )
    )
      return null;
    const stocks = dailyStocks(data.items);
    if (data.total > dailyLimit)
      return stocks.length <= daily.stock_total ? stocks : null;
    return stocks.length === daily.stock_total &&
      previewMatches(preview, stocks)
      ? stocks
      : null;
  }
  if (
    data.date !== scope.date ||
    data.scope !== "day" ||
    data.complete !== true ||
    data.type != null ||
    data.origin != null ||
    data.items.length !== data.filtered_total ||
    data.items.length !== data.total
  )
    return null;
  const start = Date.parse(scope.date + "T00:00:00+08:00");
  if (
    data.items.some((row) =>
      [row.first_seen_at_ms, row.last_seen_at_ms, row.confirmed_at_ms].some(
        (stamp) =>
          Number.isSafeInteger(stamp) &&
          stamp > 0 &&
          (stamp < start || stamp >= start + 86_400_000),
      ),
    )
  )
    return null;
  if (scope.kind === "live")
    return otherConfirmations(scope.summary, data.items, preview);
  if (scope.archive.event_count !== data.total) return null;
  const stocks = monitorStocks(data.items);
  return stocks.length === scope.archive.stock_count &&
    previewMatches(preview, stocks)
    ? stocks
    : null;
}

function previewMatches(preview: BellStock[], stocks: BellStock[]) {
  const counts = new Map(stocks.map((s) => [s.instrument_id, s.count]));
  return preview.every(
    (s) =>
      counts.has(s.instrument_id) &&
      (s.count == null || counts.get(s.instrument_id) === s.count),
  );
}

export function bellMatches(
  stocks: BellStock[],
  filters: BellFilters,
  kind: BellScope["kind"],
) {
  const matches = makeFuzzyMatcher(filters.query);
  const rows = [];
  const counts = new Map<string, number>();
  for (const stock of stocks) {
    if (filters.read && stock.unread !== (filters.read === "unread")) continue;
    const records = [];
    for (const r of stock.records) {
      if (
        filters.condition &&
        (kind === "daily" ? r.source : r.label) !== filters.condition
      )
        continue;
      if (
        !matches(
          stock.instrument_id,
          stock.code,
          stock.name,
          r.label,
          r.source,
          r.event?.title,
          r.event?.reason,
          r.signal?.detail,
        )
      )
        continue;
      const state = r.state || "unknown";
      counts.set("", (counts.get("") ?? 0) + 1);
      counts.set(state, (counts.get(state) ?? 0) + 1);
      if (!filters.state || filters.state === state) records.push(r);
    }
    if (records.length) rows.push({ stock, records });
  }
  // A different condition on the same stock must not dictate its position
  // once filtered. Live ordering belongs to the bell's unread-first summary.
  if (kind !== "live") {
    const latest = (r: BellRecord) =>
      Number.isFinite(r.at) ? r.at! : -Infinity;
    rows.sort((a, b) => latest(b.records[0]) - latest(a.records[0]));
  }
  return { rows, counts };
}
