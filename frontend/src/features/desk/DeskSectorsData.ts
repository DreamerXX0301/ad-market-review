import { sectorActivityField, type Row } from "../../lib/api";
import { amountActivityView } from "../market/amountActivityPresentation";
import type { SectorActivityMetric } from "../market/sectorExplorerPresentation";
import type { Accessor } from "./tableOrder";

type SectorColumn = { key: string; label: string; read: Accessor<Row> };
const name = { key: "name", label: "方向", read: (row: Row) => row.name };
const change = {
  key: "change_pct",
  label: "当日涨幅",
  read: (row: Row) => row.change_pct,
};
const amount = {
  key: "amount",
  label: "来源成交额",
  read: (row: Row) => row.amount,
};
const activity = (metric: SectorActivityMetric): SectorColumn => ({
  key: "activity_" + metric,
  label: metric === "amount" ? "近 10 日成交额榜" : "近 10 日上涨榜",
  read: (row) =>
    amountActivityView(row[sectorActivityField]?.[metric], 10).count,
});
const week: SectorColumn = {
  key: "return_7d_pct",
  label: "近 7 日涨幅",
  read: (row) => row._sector_metrics?.return_7d_pct,
};
const closeLimit: SectorColumn = {
  key: "_sector_limit_sort",
  label: "收盘涨停",
  read: (row) => row._sector_metrics?.daily_limit_up_count,
};
const regular: SectorColumn[] = [
  name,
  change,
  week,
  amount,
  closeLimit,
  activity("change_pct"),
  activity("amount"),
];
const broken: SectorColumn[] = [
  name,
  change,
  week,
  {
    key: "_sector_broken_up_sort",
    label: "已封",
    read: (r) =>
      r._sector_broken_up_sort ?? r._sector_broken?.observed_limit_up_count,
  },
  {
    key: "_sector_broken_sort",
    label: "未封",
    read: (r) =>
      r._sector_broken_sort ?? r._sector_broken?.observed_broken_count,
  },
  {
    key: "_sector_touch_sort",
    label: "触板",
    read: (r) => r._sector_touch_sort ?? r._sector_broken?.observed_touch_count,
  },
  {
    key: "_sector_broken_rate_sort",
    label: "未封比例",
    read: (r) => r._sector_broken_rate_sort,
  },
  {
    key: "membership_date",
    label: "成员采集",
    read: (r) => r._sector_broken?.membership_date,
  },
];
export const featuredColumns = [
  { ...name, label: "名称" },
  { ...change, label: "涨跌幅" },
  week,
  closeLimit,
  { ...amount, label: "成交额" },
];
export function sectorTableColumns(isBroken: boolean) {
  return isBroken ? broken : regular;
}
