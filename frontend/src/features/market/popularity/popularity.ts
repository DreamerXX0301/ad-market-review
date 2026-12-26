import { createStockNavigation } from "../../../components/stockNavigation";

export const base = "/market/stock-popularity";
export const sources = ["ths", "em", "cls"] as const;
export type Source = (typeof sources)[number];
export type Mode = Source | "joint";
export type Group =
  "all" | "up" | "down" | "new" | "out" | "three" | "two" | "one" | "ten";
export type Order = Source | "score" | "delta" | "change";
export const labels = {
  ths: "同花顺",
  em: "东方财富",
  cls: "财联社",
  joint: "三榜对照",
};
export const groupNames: Record<Group, string> = {
  all: "全部",
  up: "升温",
  down: "降温",
  new: "新进",
  out: "退出",
  three: "三榜同上",
  two: "上两榜",
  one: "仅一榜",
  ten: "同进前 10",
};
export type Rank = {
  rank: number | null;
  previous_rank: number | null;
  score: number | null;
  heat: string | null;
  state: "new" | "up" | "down" | "same" | "out" | null;
  moves: number | null;
  delta: number | null;
};
export type Movement = {
  date: string;
  kind: "limitup" | "breakpool";
  close: number;
  change_pct: number | null;
  source: string;
  first?: string | null;
  last?: string | null;
  limit_time?: string | null;
  details_source?: string | null;
  boards?: number | null;
  reason?: string | null;
  from_high_pct?: number | null;
};
export type PopularStock = {
  instrument_id: string;
  name: string;
  chart_available: boolean;
  close: number | null;
  change_pct: number | null;
  ranks: Record<Source, Rank>;
  count: number;
  score: number | null;
  delta: number | null;
  new: boolean;
  out: boolean;
  events: Movement[];
  noon_history: {
    date: string;
    rank: number;
    heat: string | null;
    new: boolean;
    previous_rank: number | null;
  }[];
};
export type Board = {
  source_ms: number | null;
  source_display?: string;
  received_ms: number | null;
  total: number;
  error: string | null;
  complete: boolean;
  previous_complete: boolean;
  source_sha256: string | null;
};
export type Task = {
  task_id: string;
  status: string;
  progress?: number;
  message?: string;
  error_summary?: string;
};
export type Data = {
  date: string;
  today: string;
  last_date: string | null;
  noon_dates: string[];
  noon_sessions?: { date: string; total: number | null }[];
  current_slot: string;
  hours: string[];
  slots: { id: string; label: string; mode: string; status?: string }[];
  slot: string | null;
  previous: string | null;
  boards: Record<Source, Board>;
  items: PopularStock[];
  quote_date: string | null;
  warnings: string[];
  coverage: { date: string; limit_up: boolean; broken: boolean }[];
  job: Task | null;
  plan: { enabled: boolean; revision: number };
  can_capture: boolean;
  ths_gap: string | null;
  trading: boolean | null;
};

export function titleOf(key: Mode, slot: string | null) {
  if (key === "ths")
    return slot === "day"
      ? "同花顺自然日榜"
      : slot === "noon"
        ? "同花顺午间小时榜"
        : "同花顺小时榜";
  return key === "em"
    ? "东方财富人气榜"
    : key === "cls"
      ? "财联社热股榜"
      : labels.joint;
}
export const full = (data: Data) =>
  sources.every((k) => data.boards[k].complete);
export const primary = (data: Data) =>
  sources.find((k) => data.boards[k].total > 0) ?? "ths";
export const point = (row: PopularStock, mode: Mode) =>
  mode === "joint" ? row : row.ranks[mode];
export const score = (value: number | null) =>
  value == null ? "—" : value.toFixed(1);
export function formatHeat(value: string | null) {
  if (value == null) return "—";
  // Keep the provider's full precision, even above Number.MAX_SAFE_INTEGER.
  const [whole, raw] = value.split(".");
  const fraction = raw?.replace(/0+$/, "");
  const grouped = whole.replace(/\B(?=(\d{3})+$)/g, ",");
  return fraction ? grouped + "." + fraction : grouped;
}
export const signed = (value: number | null) =>
  value == null ? "—" : (value > 0 ? "+" : "") + score(value);
export const tone = (value?: number | null) =>
  value == null ? "" : value > 0 ? "up" : value < 0 ? "dn" : "flat";
export function time(ms: number | null) {
  return ms == null
    ? "—"
    : new Date(ms + 8 * 3600 * 1000).toISOString().slice(11, 19);
}
export function dateTime(ms: number | null, day: string) {
  if (ms == null) return "—";
  const date = new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 10);
  return (date === day ? "" : date + " ") + time(ms);
}
export function stateFor(row: PopularStock, mode: Mode) {
  if (mode !== "joint") return row.ranks[mode].state;
  if (row.new) return "new";
  if (row.out) return "out";
  return row.delta == null
    ? null
    : row.delta > 0
      ? "up"
      : row.delta < 0
        ? "down"
        : "same";
}
export function includes(row: PopularStock, mode: Mode, group: Group) {
  const state = stateFor(row, mode);
  if (group === "out") return state === "out";
  if (mode === "joint" ? !row.count : !row.ranks[mode].rank) return false;
  if (group === "all") return true;
  if (group === "ten")
    return sources.every((k) => (row.ranks[k].rank ?? Infinity) <= 10);
  if (group === "three" || group === "two" || group === "one")
    return row.count === { three: 3, two: 2, one: 1 }[group];
  return state === group;
}
export function defaultOrder(mode: Mode): Order {
  return mode === "joint" ? "score" : mode;
}
export function selection(
  data: Data,
  mode: Mode,
  group: Group,
  query: string,
  order: Order,
  asc: boolean,
) {
  const term = query.trim().toUpperCase();
  const items = data.items.filter(
    (row) =>
      includes(row, mode, group) &&
      (!term ||
        row.name.toUpperCase().includes(term) ||
        row.instrument_id.includes(term)),
  );
  const value = (r: PopularStock) =>
    order === "change"
      ? r.change_pct
      : order === "score" || order === "delta"
        ? point(r, mode)[order]
        : group === "out" && order === mode
          ? r.ranks[order].previous_rank
          : r.ranks[order].rank;
  return items.sort((a, b) => {
    const x = value(a),
      y = value(b);
    if (x == null && y != null) return 1;
    if (x != null && y == null) return -1;
    if (x != null && y != null && x !== y) return asc ? x - y : y - x;
    return (
      (mode === "joint"
        ? b.count - a.count
        : (a.ranks[mode].rank ?? 999) - (b.ranks[mode].rank ?? 999)) ||
      (a.ranks.ths.rank ?? 999) - (b.ranks.ths.rank ?? 999) ||
      a.instrument_id.localeCompare(b.instrument_id)
    );
  });
}
export function navigation(data: Data, mode: Mode, items: PopularStock[]) {
  const close = data.quote_date;
  if (!close) return undefined;
  return createStockNavigation(
    items
      .filter((r) => r.chart_available)
      .map((r) => ({
        instrument_id: r.instrument_id,
        name: r.name,
        code: r.instrument_id.slice(0, 6),
      })),
    {
      source: "market",
      entry: "profile",
      label: titleOf(mode, data.slot),
      scopeKey: ["stock-popularity", data.date, data.slot, mode].join(":"),
      asOf: close,
      // App supplies the observation date via sourceDate. The navigation
      // observationDate flag is reserved for replays that disable chips.
      maxChartDate: close,
    },
  );
}

export function nextRefresh(epoch: number) {
  // Only reread local results. The midnight capture starts a minute later.
  const hour = 3_600_000;
  const elapsed = epoch % hour;
  const midnight = new Date(epoch + 8 * hour).getUTCHours() === 0;
  const checks = midnight
    ? [10_000, 70_000, 120_000, 300_000]
    : [10_000, 60_000, 300_000];
  const next = checks.find((ms) => ms > elapsed);
  return (next ?? hour + 10_000) - elapsed;
}

// Use the server's Beijing slot, including manual-HH outside the window.
export function upcomingHour(current: string) {
  const hour = current.startsWith("manual-")
    ? current.slice(7)
    : current.slice(0, 2);
  return hour === "23"
    ? "明天 00:00"
    : String(Number(hour) + 1).padStart(2, "0") + ":00";
}

// A shared hourly link is scoped to one day. Changing the day must
// not silently carry an unavailable slot to another date.
export function linkedSlot(hash: string, date: string) {
  const [page, query] = hash.split("?", 2);
  if (page !== "#stock-popularity") return null;
  const params = new URLSearchParams(query);
  const slot = params.get("slot");
  return params.get("date") === date &&
    slot &&
    /^(?:[01][0-9]|2[0-3]):00$/.test(slot)
    ? slot
    : null;
}
