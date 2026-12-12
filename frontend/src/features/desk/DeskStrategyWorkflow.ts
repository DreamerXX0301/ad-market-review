import { isCalendarDate } from "../../components/marketDate";
import type { Row } from "../../lib/api";
import { candidatePriceBasis } from "../strategies/strategyPriceBasis";
import { orderRows, type SortControl, type Accessor } from "./tableOrder";
import { ruleCount } from "../strategies/historicalRules";

export type StrategyTarget = "stock" | "sector";
export const strategyPages = {
  saved: "已保存策略",
  editor: "策略编辑",
  drafts: "草稿版本",
  results: "运行结果",
  batch: "批量与跟踪",
  zone: "价区观察",
  auto: "同步后执行",
  bin: "回收站",
} as const;
export type StrategyPage = keyof typeof strategyPages;
export function strategyLocation(hash: string) {
  const [path, ...query] = hash.split("?");
  if (path !== "#strategy" || query.length > 1) return null;
  const params = new URLSearchParams(query[0]);
  const read = (key: string) => params.getAll(key);
  const types = read("target_type"),
    pages = read("view");
  const target = types[0],
    view = pages[0];
  if (
    types.length > 1 ||
    pages.length > 1 ||
    (types.length && target !== "stock" && target !== "sector") ||
    (pages.length && !Object.hasOwn(strategyPages, view)) ||
    (target === "sector" && view === "zone")
  )
    return null;
  return {
    target: (types.length ? target : view === "zone" ? "stock" : undefined) as
      StrategyTarget | undefined,
    view: pages.length ? (view as StrategyPage) : undefined,
  };
}

/** Leaving a search shortcut must not send a later tab switch back to that shortcut. */
export function strategyAddress(
  hash: string,
  target: StrategyTarget,
  view?: StrategyPage,
) {
  const current = strategyLocation(hash);
  if (!current || (!current.target && !current.view)) return hash;
  const params = new URLSearchParams(hash.slice(hash.indexOf("?") + 1));
  params.set("target_type", target);
  if (view) params.set("view", view);
  else params.delete("view");
  return "#strategy?" + params.toString();
}

/** The two fields enable the zone projection on the server. This is only a
 * directory hint. A historical result always needs its own zone_watch. */
export function usesZoneWatch(node?: Row): boolean {
  if (!node || typeof node !== "object") return false;
  const matches = (field: unknown) =>
    field === "horizontal_resistance_rejection" ||
    field === "horizontal_support_test";
  if (node.history_event)
    return (
      usesZoneWatch(node.history_event.where) ||
      usesZoneWatch(node.history_event.then)
    );
  if (node.field) return matches(node.field) || matches(node.right_field);
  const children = node.all ?? node.any;
  return Array.isArray(children) && children.some(usesZoneWatch);
}

const value = new Intl.NumberFormat("zh-CN", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
});
export function priceBand(
  zone:
    | { lower_price: number; upper_price: number; basis_date?: string }
    | undefined,
  day: string,
) {
  if (
    !zone ||
    !zone.basis_date ||
    !isCalendarDate(day) ||
    !isCalendarDate(zone.basis_date) ||
    zone.basis_date >= day ||
    !Number.isFinite(zone.lower_price) ||
    !Number.isFinite(zone.upper_price) ||
    zone.lower_price <= 0 ||
    zone.upper_price < zone.lower_price
  )
    return "待核验";
  return value.format(zone.lower_price) + "–" + value.format(zone.upper_price);
}

/** Column order excludes the shared industry column. The select and the headers
 * point to the same raw values, so the chart follows the full filtered order. */
export const resultPrice = (r: Row) => r.close_price ?? r.close;
export const resultDate = (r: Row) =>
  r.metrics?.signal_date ?? r.metrics?.observed_date;
export const resultChange = (r: Row, stock: boolean) =>
  stock ? r.metrics?.change_pct : r.metrics_by_period?.D?.change_pct;
type StrategyColumn = {
  head: string;
  order?: {
    field: string;
    label: string;
    value: (row: Row) => number | string | null | undefined;
  };
};
export function resultColumns(
  stock: boolean,
  zone: boolean,
  matched: boolean,
  run: Row | null = null,
  firstBand?: { rank: Accessor<Row>; lower: Accessor<Row> },
) {
  const columns: StrategyColumn[] = [];
  if (matched) columns.push({ head: "选择" });
  columns.push({
    head: stock ? "股票" : "板块",
    order: { field: "name", label: "名称", value: (r) => r.name },
  });
  // Keep the rank and lower bound paired with the first visible branch.
  if (zone)
    columns.push(
      {
        head: "形态与名次",
        order: firstBand && {
          field: "rank",
          label: "首条名次",
          value: firstBand.rank,
        },
      },
      {
        head: "价区（元）",
        order: firstBand && {
          field: "lower",
          label: "首条下沿",
          value: firstBand.lower,
        },
      },
    );
  columns.push({
    head: stock ? "收盘" : "收盘点位",
    order: { field: "price", label: "收盘", value: resultPrice },
  });
  if (stock && !zone)
    columns.push({
      head: "默认周期信号日",
      order: { field: "date", label: "信号日", value: resultDate },
    });
  columns.push({
    head: stock ? "默认周期涨幅" : "日涨幅",
    order: {
      field: "pct",
      label: "涨幅",
      value: (r) => resultChange(r, stock),
    },
  });
  if (stock)
    columns.push({
      head: "量能倍数",
      order: {
        field: "vol",
        label: "量能",
        value: (r) => r.metrics?.volume_ratio,
      },
    });
  columns.push(
    stock
      ? {
          head: "实际价格口径",
          order: {
            field: "basis",
            label: "实际价格口径",
            value: (r) => {
              const basis = candidatePriceBasis(r, run);
              return basis.unavailable ? null : basis.label;
            },
          },
        }
      : {
          head: "类型",
          order: { field: "kind", label: "类型", value: (r) => r.sector_kind },
        },
    { head: "判断依据" },
  );
  return columns;
}

export function directoryColumns(stock: boolean, batch: boolean) {
  const periods: Record<string, number> = { D: 1, W: 2, M: 3 };
  const columns: StrategyColumn[] = [];
  if (batch) columns.push({ head: "勾选" });
  columns.push(
    {
      head: "策略名称",
      order: { field: "name", label: "名称", value: (r) => r.name },
    },
    {
      head: "版本",
      order: { field: "version", label: "版本", value: (r) => r.version },
    },
    {
      head: "默认周期",
      order: {
        field: "period",
        label: "默认周期",
        value: (r) => periods[r.period],
      },
    },
    {
      head: "条件",
      order: {
        field: "rules",
        label: "条件数",
        value: (r) => ruleCount(r.definition),
      },
    },
  );
  if (stock)
    columns.push({
      head: "跟踪",
      order: {
        field: "tracking",
        label: "跟踪数",
        value: (r) => r.tracking_count,
      },
    });
  columns.push(
    {
      head: "最近运行日",
      order: {
        field: "recent",
        label: "运行日",
        value: (r) => r.latest_run?.business_date,
      },
    },
    { head: batch ? "运行状态" : "操作" },
  );
  return columns;
}

export function strategyOrdering(
  columns: StrategyColumn[],
  filtered: Row[],
  sort: string,
  order: (key: string) => void,
  topic?: Accessor<Row>,
) {
  const sortBy = columns.map((c) => c.order?.value ?? null);
  const options: [string, string][] = [["default", "原始顺序"]];
  for (const { order } of columns)
    if (order)
      options.push(
        [order.field + "-desc", order.label + "降序"],
        [order.field + "-asc", order.label + "升序"],
      );
  if (topic)
    options.push(
      ["topics-asc", "行业题材升序"],
      ["topics-desc", "行业题材降序"],
    );
  const [field, direction] = sort.split("-");
  const column = columns.findIndex((c) => c.order?.field === field);
  const sortControl: SortControl = {
    column: topic && field === "topics" ? -1 : column === -1 ? -2 : column,
    direction: direction === "asc" ? "asc" : "desc",
    onChange: (index, direction) => {
      const key =
        index === -1 && topic ? "topics" : columns[index]?.order?.field;
      if (key) order(key + "-" + direction);
    },
  };
  const rows = orderRows(
    filtered,
    sortControl.column === -1 ? topic : sortBy[sortControl.column],
    sortControl.direction,
  );
  return {
    options,
    table: {
      sortBy,
      sortControl,
      sortRelated: topic,
      heads: columns.map((c) => c.head),
      rows,
    },
  };
}
