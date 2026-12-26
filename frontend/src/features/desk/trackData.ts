import { useState } from "react";
import type { Row } from "../../lib/api";
import { trackingPriceContext } from "../tracking/trackingPricePresentation";
import { reviewLabel } from "./trackingReview";
import { relatedTopics } from "./relatedTopics";

const CHUNK = 200;
export function useTrackingEventsQuery(
  strategy: string,
  kind: "stock" | "sector",
) {
  const [day, choose] = useState("");
  const key = JSON.stringify([kind, strategy, day]);
  const [selected, move] = useState({ key, index: 0 });
  const index = selected.key === key ? selected.index : 0;
  const change = (index: number) => move({ key, index: Math.max(0, index) });
  const pick = (value: string) => {
    choose(value);
    change(0);
  };
  const query = new URLSearchParams({
    event_type: "alert",
    limit: String(CHUNK),
    offset: String(index * CHUNK),
  });
  if (kind === "stock") query.set("view", "browse");
  if (strategy) query.set("strategy_id", strategy);
  if (day) query.set("business_date", day);
  const endpoint =
    (kind === "stock" ? "/tracking-events?" : "/sector-tracking-events?") +
    query;
  return {
    day,
    pick,
    index,
    change,
    chunk: CHUNK,
    endpoint,
    clear: () => pick(""),
  };
}
export const orderKeys = {
  count: "当前匹配策略数",
  pct: "当日涨幅",
  entry: "各轮入池日期",
  alarms: "今日提醒轮次",
  price: "最新收盘",
  age: "跟踪交易日数",
  name: "名称",
  code: "代码",
  strategy: "策略",
  gain: "跟踪涨幅",
  remaining: "剩余交易日",
  last: "最近事件日期",
  topics: "当前题材与行业",
  trigger: "触发日",
  seen: "记录时间",
  end: "结束日期",
  entryPrice: "入池原价",
  state: "当前状态",
} as const;
export type Key = keyof typeof orderKeys;
export type Priority = { field: Key; dir: "asc" | "desc" };
export type View = "stocks" | "rounds" | "alerts" | "history";
export function availableOrders(view: View, sector = false): Key[] {
  const result: Key[] =
    view === "alerts"
      ? [
          "trigger",
          "pct",
          "price",
          "seen",
          "entry",
          "entryPrice",
          "strategy",
          "age",
        ]
      : view === "stocks"
        ? ["count", "pct", "entry", "alarms", "price", "age"]
        : [
            "age",
            "pct",
            "entry",
            "gain",
            "price",
            "entryPrice",
            "remaining",
            "last",
            "strategy",
            "state",
            view === "history" ? "end" : "alarms",
          ];
  return [...result, "name", "code", ...(!sector ? ["topics" as Key] : [])];
}
export function initialOrder(view: View): Priority[] {
  return [
    {
      field:
        view === "stocks"
          ? "count"
          : view === "history"
            ? "end"
            : view === "alerts"
              ? "trigger"
              : "age",
      dir: "desc",
    },
    { field: "pct", dir: "desc" },
  ];
}
export function orderLabel(field: Key, view: View, sector: boolean) {
  if (view === "alerts" && field === "pct") return "触发日涨幅";
  if (view === "history" && field === "pct") return "结束日涨幅";
  if (sector && field === "price")
    return view === "alerts"
      ? "触发日点位"
      : view === "history"
        ? "结束日点位"
        : "最新点位";
  if (view === "alerts" && field === "price") return "触发日收盘";
  if (field === "price" && view === "history") return "结束时收盘";
  if (field === "entry" && view === "stocks") return "最近入池日期";
  if (field === "entryPrice" && sector) return "入池点位";
  if (field === "age" && view === "stocks") return "最长跟踪交易日数";
  return orderKeys[field];
}
const compare = new Intl.Collator("zh-CN", { numeric: true });
export function trackingStatus(row: Row) {
  if (row.status && row.status !== "tracking") return row.status;
  if (row.policy_review_pending) return reviewLabel(row);
  if (row.tracking_substate === "level_watch") return "破位观察";
  if (row.tracking_substate === "resistance_watch") return "压力震荡";
  if (row.alerts?.length) return "触发 " + row.alerts.length;
  return reviewLabel(row);
}

export function trackingTopicIndex(rows: Row[], catalog: Row[], day: string) {
  const known = new Map(catalog.map((t) => [t.topic_id, t]));
  const out = new Map<string, Row>();
  for (const item of rows) {
    const row: Row = item.rounds?.[0] ?? item;
    if (
      !row.instrument_id ||
      out.has(row.instrument_id) ||
      row.current_topics_observed_date !== day ||
      !Array.isArray(row.current_topics)
    )
      continue;
    // Use the membership list read with the round, never the entry-date snapshot.
    // The catalog supplies the kind only when it still identifies the same tag.
    const tags: Row[] = [];
    for (const id of row.current_topics) {
      const t = known.get(id.topic_id);
      if (
        !t ||
        t.name !== id.name ||
        t.archived ||
        t.source_observed_date > day
      )
        continue;
      if (
        t.kind === "concept" &&
        t.provider_topic_key?.startsWith("fuyao-") &&
        ["融资融券", "沪股通", "深股通"].includes(t.name)
      )
        continue;
      tags.push({
        ...id,
        kind: t.origin === "manual" ? "manual" : t.kind,
        source_observed_date: t.source_observed_date,
      });
    }
    tags.sort(
      (a, b) =>
        Number(b.kind === "manual") - Number(a.kind === "manual") ||
        (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
    );
    const value: Row = {
      instrument_id: row.instrument_id,
      current_topics_observed_date: day,
      current_industries: tags.filter((t) => t.kind === "industry"),
      current_topics: tags.filter((t) => t.kind !== "industry"),
    };
    value.sortName =
      relatedTopics(value, day, "current")
        .map((t) => t.name)
        .join("、") || null;
    out.set(row.instrument_id, value);
  }
  return out;
}
export function priorityFirst(
  items: Priority[],
  field: Key,
  dir: Priority["dir"],
): Priority[] {
  return [{ field, dir }, ...items.filter((item) => item.field !== field)];
}
export function keyAt(
  row: Row,
  key: Key,
  topics?: Map<string, Row>,
): number | string | null | undefined {
  switch (key) {
    case "count":
      return row.strategy_count;
    case "pct":
      return row.today_change_pct;
    case "entry":
      return row.last_entry_date ?? row.entry_business_date;
    case "alarms":
      return (
        row.triggered_round_count ??
        (Array.isArray(row.alerts) ? Number(row.alerts.length > 0) : null)
      );
    case "price":
      return row.observed_close !== undefined
        ? row.observed_close
        : row.latest_price;
    case "age":
      return row.rounds
        ? row.rounds.every((r: Row) => Number.isInteger(r.trading_age))
          ? Math.max(...row.rounds.map((r: Row) => r.trading_age))
          : null
        : row.trading_age;
    case "name":
      return row.name;
    case "code":
      return row.instrument_id ?? row.topic_code;
    case "strategy":
      return row.strategy_name;
    case "gain":
      return trackingPriceContext(row).change;
    case "remaining":
      return row.remaining_sessions;
    case "last":
      return row.latest_event?.business_date;
    case "topics":
      return topics?.get(row.instrument_id)?.sortName;
    case "state":
      return trackingStatus(row);
    case "trigger":
      return row.business_date;
    case "seen":
      return row.recorded_at_ms;
    case "end":
      return row.end_business_date;
    case "entryPrice":
      return row.entry_price;
  }
}
function missing(v: unknown) {
  return (
    v == null || v === "" || (typeof v === "number" && !Number.isFinite(v))
  );
}
/** Precompute expensive keys once per record. Uncertain values sort last in either direction. */
export function orderedTracking(
  rows: Row[],
  order: Priority[],
  topics?: Map<string, Row>,
) {
  const values = rows.map((row) => ({
    row,
    keys: order.map((o) => keyAt(row, o.field, topics)),
  }));
  return values
    .sort((a, b) => {
      for (let i = 0; i < order.length; i++) {
        const x = a.keys[i],
          y = b.keys[i];
        const empty = Number(missing(x)) - Number(missing(y));
        if (empty) return empty;
        if (missing(x) || x === y) continue;
        const delta =
          typeof x === "number" && typeof y === "number"
            ? x - y
            : compare.compare(String(x), String(y));
        if (delta) return order[i].dir === "asc" ? delta : -delta;
      }
      return 0;
    })
    .map((item) => item.row);
}

export function countsFor(rows: Row[]) {
  const stocks = new Set<string>();
  let pending = 0;
  for (const row of rows)
    if (row.level_unknown_reason) {
      pending++;
      if (row.instrument_id) stocks.add(row.instrument_id);
    }
  return { pending, stocks: stocks.size };
}
