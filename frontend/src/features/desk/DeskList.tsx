/** Stock, sort and market controls shared by the prototype's compact tables. */
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import type { ReactNode } from "react";
import type { Row } from "../../lib/api";
import {
  createStockNavigation,
  type StockNavigation,
} from "../../components/stockNavigation";
import { boardTags } from "../market/boardPresentation";
import { memberHasConfirmedDailyLimit } from "../market/memberDailyLimit";
import type { MarketSort } from "../market/marketPresentation";
import type { OpenStock } from "./DeskRanks";

export function SortBy({
  field,
  label,
  sort,
  change,
}: {
  field: string;
  label: string;
  sort: MarketSort;
  change: (v: string) => void;
}) {
  const active = sort.key === field;
  const Mark = !active
    ? ArrowUpDown
    : sort.order === "asc"
      ? ArrowUp
      : ArrowDown;
  return (
    <button
      type="button"
      className={"sort-btn" + (active ? " on" : "")}
      onClick={() => change(field)}
      aria-label={
        label +
        "排序" +
        (active ? (sort.order === "asc" ? " · 当前升序" : " · 当前降序") : "")
      }
      title={
        "点击按" +
        label +
        (active && sort.order === "desc" ? "升序" : "降序") +
        "排列，未知值排在末尾"
      }
    >
      {label}
      <Mark size={13} />
    </button>
  );
}
export function nextSort(sort: MarketSort, key: string): MarketSort {
  return {
    key,
    order: sort.key === key && sort.order === "desc" ? "asc" : "desc",
  };
}

export const boards = [
  ["all", "全部市场"],
  ["main", "主板"],
  ["chinext", "创业板"],
  ["star", "科创板"],
  ["beijing", "北交所"],
  ["unknown", "未知"],
] as const;
export function BoardSelect({
  value,
  change,
}: {
  value: string;
  change: (v: string) => void;
}) {
  return (
    <select
      className="select"
      aria-label="上市板块"
      value={value}
      onChange={(e) => change(e.target.value)}
    >
      {boards.map(([key, label]) => (
        <option value={key} key={key}>
          {label}
        </option>
      ))}
    </select>
  );
}

export function StockName({
  row: r,
  date,
  asOf = date,
  initialPriceBasis,
  snapshotId,
  rows,
  onStock,
  label,
  scope,
  source = "market",
  badge,
  showHeight = true,
}: {
  row: Row;
  date: string;
  asOf?: string | null;
  initialPriceBasis?: StockNavigation["initialPriceBasis"];
  snapshotId?: string;
  rows: readonly Row[];
  onStock?: OpenStock;
  label: string;
  scope?: string;
  source?: StockNavigation["source"];
  badge?: ReactNode;
  showHeight?: boolean;
}) {
  const code = r.instrument_id;
  const tag = showHeight
    ? boardTags(r, date, snapshotId, { types: false, volume: false }).find(
        (v) => v.dimension === "height",
      )
    : null;
  const limit = showHeight && memberHasConfirmedDailyLimit(r, date);
  return (
    <div className="ui-stock">
      <button
        type="button"
        className="s-name"
        disabled={!code || !asOf || !onStock}
        onClick={() => {
          if (asOf)
            onStock?.(
              code,
              createStockNavigation(rows, {
                source,
                entry: "profile",
                label,
                scopeKey: scope || date + "|" + label,
                asOf,
                initialPriceBasis,
              }),
            );
        }}
      >
        <b>{r.name || r.stock_name || code}</b>
        <small>{r.code || code?.split(".")[0]}</small>
      </button>
      {badge ??
        (tag || limit ? (
          <span className="tag u" title={tag?.detail || "当日已确认收盘涨停"}>
            {tag?.label || "涨停"}
          </span>
        ) : null)}
    </div>
  );
}
