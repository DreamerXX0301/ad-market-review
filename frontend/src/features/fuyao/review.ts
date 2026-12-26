import type { Row } from "../../lib/api";

export const base = "/market/fuyao-review";
export type Scope = "feed" | "day" | "stock" | "current" | "boards";
export const stockPattern = /^[0-9]{6}\.(?:SH|SZ|BJ)$/;
export function context(
  scope: Scope,
  date?: string,
  symbol?: string,
  section?: string,
) {
  const params: Record<string, string> = { scope };
  if (scope === "boards" || scope === "feed") params.view = "summary";
  if (scope === "day" || scope === "stock") {
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
    params.date = date;
  }
  if (scope === "current" || scope === "stock") {
    if (!symbol || !stockPattern.test(symbol)) return null;
    params.instrument_id = symbol;
  }
  if (section) params.section = section;
  return params;
}

const formatter = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai",
  hour12: false,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});
export const stamp = (ms?: number) =>
  typeof ms === "number" && Number.isFinite(ms) ? formatter.format(ms) : "—";
export const ratio = (value: number | null) =>
  typeof value === "number" && Number.isFinite(value) ? value * 100 : null;
export const clock = (ms: number, day: string) =>
  ms ? stamp(ms).slice(stamp(ms).startsWith(day) ? 11 : 5, 16) : "—";

export function movement(label?: string) {
  if (!label) return "other";
  if (/跌|跳水|下挫|回落|下行/.test(label)) return "fall";
  if (/涨|拉升|冲高|上行/.test(label)) return "rise";
  return "other";
}

export function stockSignals(data: Row, symbol: string, day: string) {
  if (data?.instrument_id !== symbol || data.date !== day) return null;
  const market = data.day_sections || {};
  const stock = data.sections || {};
  const preferred = (key: string) =>
    [market[key], stock[key]]
      .filter(Boolean)
      .sort((a, b) => b.fetched_at_ms - a.fetched_at_ms);
  const merged = (key: string, field: string) => {
    const unique = new Map<string, Row>();
    for (const section of preferred(key)) {
      for (const row of section.items) {
        if (
          row.symbol === symbol &&
          row[field] &&
          stamp(row[field]).startsWith(day) &&
          !unique.has(row.id)
        )
          unique.set(row.id, row);
      }
    }
    return Array.from(unique.values()).sort((a, b) => b[field] - a[field]);
  };
  const rank =
    market.hot?.items.find((x: Row) => x.id === symbol)?.rank ??
    stock.trend?.items.find((x: Row) => x.id === day)?.rank;
  return {
    rank,
    anomalies: merged("anomaly", "published"),
    auction: merged("auction", "time"),
    prior: (stock.anomaly?.items || []).filter(
      (row: Row) =>
        row.symbol === symbol &&
        row.published &&
        stamp(row.published).slice(0, 10) < day,
    ),
    warning: preferred("anomaly").find((s) => s.warning)?.warning,
    captured: preferred("anomaly")[0]?.fetched_at_ms,
  };
}

const category: Record<string, string> = {
  industry: "行业",
  cn_industry: "行业",
  cn_concept: "概念",
  region: "地域",
  cn_region: "地域",
  tszs: "特色",
};
export function boardGroups(boards: Row[], known: Row[] = []) {
  const existing = new Set(
    known
      .filter((item) => item.source === "fuyao")
      .map((item) => item.source_code)
      .filter(Boolean),
  );
  const groups = new Map<string, Row[]>();
  for (const board of boards) {
    if (existing.has(board.code)) continue;
    const kind = category[board.type] || board.type;
    const items = groups.get(kind) || [];
    items.push(board);
    groups.set(kind, items);
  }
  const order: Record<string, number> = { 行业: 0, 概念: 1, 地域: 2, 特色: 3 };
  return Array.from(groups, ([label, rows]) => ({ label, rows })).sort(
    (a, b) => (order[a.label] ?? 4) - (order[b.label] ?? 4),
  );
}
